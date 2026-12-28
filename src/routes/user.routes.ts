
import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";

import { getDB } from "../server.js";
import { verifyToken } from "../middleware/auth.middleware.js";

const router = Router();

type UserRole = "user" | "seller" | "admin";

type SellerStatus = "pending" | "approved" | "rejected";

interface User {
  _id: ObjectId;
  name?: string;
  email: string;
  image?: string;
  role?: UserRole;
  phone?: string;
  address?: string;
  sellerStatus?: SellerStatus;
  businessName?: string;
  businessDescription?: string;
  isBanned?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

interface SellerApplication {
  _id?: ObjectId;
  userId: ObjectId;
  businessName: string;
  businessDescription: string;
  nidOrDocument: string;
  status: SellerStatus;
  reviewedBy?: string;
  reviewedAt?: Date;
  createdAt: Date;
}

const getUserEmail = (req: Request): string | null => {
  const email = req.user?.email;

  if (typeof email !== "string" || !email.trim()) {
    return null;
  }

  return email.trim().toLowerCase();
};

router.use(verifyToken);

// ==========================================
// GET MY PROFILE
// ==========================================

router.get("/", async (req: Request, res: Response) => {
  try {
    const email = getUserEmail(req);

    if (!email) {
      return res.status(401).json({
        success: false,
        message: "User authentication required.",
      });
    }

    const db = getDB();

    const user = await db.collection<User>("user").findOne(
      { email },
      {
        projection: {
          _id: 1,
          name: 1,
          email: 1,
          image: 1,
          role: 1,
          phone: 1,
          address: 1,
          sellerStatus: 1,
          businessName: 1,
          businessDescription: 1,
          isBanned: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      }
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Profile fetched successfully.",
      data: user,
    });
  } catch (error) {
    console.error("Get profile error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch profile.",
    });
  }
});

// ==========================================
// UPDATE MY PROFILE
// ==========================================

router.patch("/", async (req: Request, res: Response) => {
  try {
    const email = getUserEmail(req);

    if (!email) {
      return res.status(401).json({
        success: false,
        message: "User authentication required.",
      });
    }

    const { name, image, phone, address } = req.body;

    const updateData: {
      name?: string;
      image?: string;
      phone?: string;
      address?: string;
      updatedAt: Date;
    } = {
      updatedAt: new Date(),
    };

    if (name !== undefined) {
      if (
        typeof name !== "string" ||
        name.trim().length < 2 ||
        name.trim().length > 100
      ) {
        return res.status(400).json({
          success: false,
          message: "Name must be between 2 and 100 characters.",
        });
      }

      updateData.name = name.trim();
    }

    if (image !== undefined) {
      if (typeof image !== "string" || image.length > 2048) {
        return res.status(400).json({
          success: false,
          message: "Invalid profile image.",
        });
      }

      updateData.image = image.trim();
    }

    if (phone !== undefined) {
      if (typeof phone !== "string" || phone.trim().length > 30) {
        return res.status(400).json({
          success: false,
          message: "Invalid phone number.",
        });
      }

      updateData.phone = phone.trim();
    }

    if (address !== undefined) {
      if (typeof address !== "string" || address.trim().length > 300) {
        return res.status(400).json({
          success: false,
          message: "Invalid address.",
        });
      }

      updateData.address = address.trim();
    }

    const db = getDB();

    const result = await db.collection<User>("user").updateOne(
      { email },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        success: false,
        message: "User not found.",
      });
    }

    const updatedUser = await db.collection<User>("user").findOne(
      { email },
      {
        projection: {
          _id: 1,
          name: 1,
          email: 1,
          image: 1,
          role: 1,
          phone: 1,
          address: 1,
          sellerStatus: 1,
          businessName: 1,
          businessDescription: 1,
          isBanned: 1,
          updatedAt: 1,
        },
      }
    );

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully.",
      data: updatedUser,
    });
  } catch (error) {
    console.error("Update profile error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to update profile.",
    });
  }
});

// ==========================================
// SUBMIT SELLER APPLICATION
// ==========================================

router.post(
  "/seller-application",
  async (req: Request, res: Response) => {
    try {
      const email = getUserEmail(req);

      if (!email) {
        return res.status(401).json({
          success: false,
          message: "User authentication required.",
        });
      }

      const { businessName, businessDescription, nidOrDocument } =
        req.body;

      if (
        typeof businessName !== "string" ||
        businessName.trim().length < 2 ||
        businessName.trim().length > 100
      ) {
        return res.status(400).json({
          success: false,
          message: "Business name must be between 2 and 100 characters.",
        });
      }

      if (
        typeof businessDescription !== "string" ||
        businessDescription.trim().length < 20 ||
        businessDescription.trim().length > 1000
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Business description must be between 20 and 1000 characters.",
        });
      }

      if (
        typeof nidOrDocument !== "string" ||
        !nidOrDocument.trim() ||
        nidOrDocument.trim().length > 2048
      ) {
        return res.status(400).json({
          success: false,
          message: "A valid NID or document reference is required.",
        });
      }

      const db = getDB();

      const user = await db.collection<User>("user").findOne({
        email,
      });

      if (!user) {
        return res.status(404).json({
          success: false,
          message: "User not found.",
        });
      }

      if (user.isBanned) {
        return res.status(403).json({
          success: false,
          message: "Banned users cannot apply for seller access.",
        });
      }

      if (user.role === "admin" || user.role === "seller") {
        return res.status(400).json({
          success: false,
          message: "You already have seller or admin access.",
        });
      }

      if (user.sellerStatus === "approved") {
        return res.status(400).json({
          success: false,
          message: "Your seller application is already approved.",
        });
      }

      const existingApplication = await db
        .collection<SellerApplication>("sellerApplications")
        .findOne({
          userId: user._id,
          status: "pending",
        });

      if (existingApplication) {
        return res.status(409).json({
          success: false,
          message: "You already have a pending seller application.",
        });
      }

      const application: SellerApplication = {
        userId: user._id,
        businessName: businessName.trim(),
        businessDescription: businessDescription.trim(),
        nidOrDocument: nidOrDocument.trim(),
        status: "pending",
        createdAt: new Date(),
      };

      const applicationResult = await db
        .collection<SellerApplication>("sellerApplications")
        .insertOne(application);

      await db.collection<User>("user").updateOne(
        { _id: user._id },
        {
          $set: {
            sellerStatus: "pending",
            businessName: businessName.trim(),
            businessDescription: businessDescription.trim(),
            updatedAt: new Date(),
          },
        }
      );

      return res.status(201).json({
        success: true,
        message: "Seller application submitted successfully.",
        data: {
          applicationId: applicationResult.insertedId,
          status: "pending",
        },
      });
    } catch (error) {
      console.error("Submit seller application error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to submit seller application.",
      });
    }
  }
);

export default router;
