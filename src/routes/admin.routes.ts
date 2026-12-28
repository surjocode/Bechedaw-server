
import {
  Router,
  type Request,
  type Response,
  type RequestHandler,
} from "express";
import { ObjectId } from "mongodb";

import { getDB } from "../server.js";
import { verifyToken } from "../middleware/auth.middleware.js";

const router = Router();

const LISTING_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "sold",
  "active",
] as const;

const LISTING_CONDITIONS = [
  "new",
  "like-new",
  "used",
  "refurbished",
] as const;

type ListingStatus = (typeof LISTING_STATUSES)[number];
type ListingCondition = (typeof LISTING_CONDITIONS)[number];

interface SellerApplication {
  _id?: ObjectId;
  userId: ObjectId;
  businessName: string;
  businessDescription: string;
  nidOrDocument: string;
  status: "pending" | "approved" | "rejected";
  reviewedBy?: string;
  reviewedAt?: Date;
  createdAt: Date;
}

const isValidId = (id: unknown): id is string =>
  typeof id === "string" && ObjectId.isValid(id);

const sendError = (
  res: Response,
  status: number,
  message: string
) => {
  return res.status(status).json({
    success: false,
    message,
  });
};

// ==========================================
// VERIFY CURRENT ADMIN FROM DATABASE
// ==========================================

const verifyCurrentAdmin: RequestHandler = async (
  req: Request,
  res: Response,
  next
): Promise<void> => {
  try {
    const email = req.user?.email?.toLowerCase();

    if (!email) {
      res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
      return;
    }

    const db = getDB();

    const admin = await db.collection("user").findOne({
      email,
      role: "admin",
      isBanned: { $ne: true },
    });

    if (!admin) {
      res.status(403).json({
        success: false,
        message: "Admin permission is not valid.",
      });
      return;
    }

    next();
  } catch (error) {
    console.error("Admin verification error:", error);

    res.status(500).json({
      success: false,
      message: "Failed to verify admin permission.",
    });
  }
};

// Protect all admin routes
router.use(verifyToken, verifyCurrentAdmin);

// ==========================================
// GET ALL USERS
// ==========================================

router.get("/users", async (_req: Request, res: Response) => {
  try {
    const db = getDB();

    const users = await db
      .collection("user")
      .find(
        {},
        {
          projection: {
            name: 1,
            email: 1,
            image: 1,
            role: 1,
            phone: 1,
            address: 1,
            sellerStatus: 1,
            businessName: 1,
            isBanned: 1,
            createdAt: 1,
          },
        }
      )
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({
      success: true,
      message: "Users fetched successfully.",
      data: users,
    });
  } catch (error) {
    console.error("Get users error:", error);

    return sendError(res, 500, "Failed to fetch users.");
  }
});

// ==========================================
// UPDATE USER ROLE
// SELLER ROLE ONLY THROUGH APPLICATION
// ==========================================

router.patch(
  "/users/:id/role",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { role } = req.body as {
        role?: unknown;
      };

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid user ID.");
      }

      if (
        role !== "user" &&
        role !== "seller" &&
        role !== "admin"
      ) {
        return sendError(res, 400, "Invalid user role.");
      }

      // Seller role must only be assigned through
      // the seller application approval process.
      if (role === "seller") {
        return sendError(
          res,
          403,
          "Seller role can only be assigned by approving a seller application."
        );
      }

      const db = getDB();
      const userId = new ObjectId(id);

      const targetUser = await db.collection("user").findOne({
        _id: userId,
      });

      if (!targetUser) {
        return sendError(res, 404, "User not found.");
      }

      if (targetUser.isBanned === true) {
        return sendError(
          res,
          403,
          "Cannot change the role of a banned user."
        );
      }

      const updateResult =
        role === "user"
          ? await db.collection("user").updateOne(
              {
                _id: userId,
                isBanned: { $ne: true },
              },
              {
                $set: {
                  role: "user",
                  updatedAt: new Date(),
                },
                $unset: {
                  sellerStatus: "",
                },
              }
            )
          : await db.collection("user").updateOne(
              {
                _id: userId,
                isBanned: { $ne: true },
              },
              {
                $set: {
                  role: "admin",
                  updatedAt: new Date(),
                },
              }
            );

      if (updateResult.matchedCount === 0) {
        return sendError(res, 404, "User not found.");
      }

      return res.status(200).json({
        success: true,
        message: `User role changed to ${role} successfully.`,
      });
    } catch (error) {
      console.error("Update user role error:", error);

      return sendError(
        res,
        500,
        "Failed to update user role."
      );
    }
  }
);

// ==========================================
// GET ALL SELLER APPLICATIONS
// ==========================================

router.get(
  "/seller-applications",
  async (req: Request, res: Response) => {
    try {
      const db = getDB();
      const status = req.query.status;

      const filter: {
        status?: "pending" | "approved" | "rejected";
      } = {};

      if (status !== undefined) {
        if (
          status !== "pending" &&
          status !== "approved" &&
          status !== "rejected"
        ) {
          return sendError(res, 400, "Invalid application status.");
        }

        filter.status = status;
      }

      const applications = await db
        .collection<SellerApplication>("sellerApplications")
        .aggregate([
          { $match: filter },
          { $sort: { createdAt: -1 } },
          {
            $lookup: {
              from: "user",
              localField: "userId",
              foreignField: "_id",
              as: "user",
            },
          },
          {
            $unwind: {
              path: "$user",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $project: {
              businessName: 1,
              businessDescription: 1,
              nidOrDocument: 1,
              status: 1,
              reviewedBy: 1,
              reviewedAt: 1,
              createdAt: 1,
              userId: 1,
              "user.name": 1,
              "user.email": 1,
              "user.phone": 1,
              "user.image": 1,
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Seller applications fetched successfully.",
        data: applications,
      });
    } catch (error) {
      console.error("Get seller applications error:", error);

      return sendError(
        res,
        500,
        "Failed to fetch seller applications."
      );
    }
  }
);

// ==========================================
// APPROVE SELLER APPLICATION
// ==========================================

router.patch(
  "/seller-applications/:id/approve",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid application ID.");
      }

      const adminEmail = req.user?.email?.toLowerCase();

      if (!adminEmail) {
        return sendError(res, 401, "Authentication required.");
      }

      const db = getDB();
      const applicationId = new ObjectId(id);

      const application = await db
        .collection<SellerApplication>("sellerApplications")
        .findOne({
          _id: applicationId,
        });

      if (!application) {
        return sendError(res, 404, "Seller application not found.");
      }

      if (application.status !== "pending") {
        return sendError(
          res,
          409,
          "This application has already been reviewed."
        );
      }

      const user = await db.collection("user").findOne({
        _id: application.userId,
      });

      if (!user) {
        return sendError(
          res,
          404,
          "Applicant user account not found."
        );
      }

      if (user.isBanned === true) {
        return sendError(
          res,
          403,
          "Banned users cannot become sellers."
        );
      }

      if (user.role === "admin") {
        return sendError(
          res,
          400,
          "Admin accounts cannot use seller applications."
        );
      }

      const now = new Date();

      const updateResult = await db.collection("user").updateOne(
        {
          _id: application.userId,
          role: { $ne: "admin" },
          isBanned: { $ne: true },
        },
        {
          $set: {
            role: "seller",
            sellerStatus: "approved",
            businessName: application.businessName,
            businessDescription: application.businessDescription,
            updatedAt: now,
          },
        }
      );

      if (updateResult.matchedCount === 0) {
        return sendError(
          res,
          409,
          "Applicant account cannot be approved."
        );
      }

      const applicationResult = await db
        .collection<SellerApplication>("sellerApplications")
        .updateOne(
          {
            _id: applicationId,
            status: "pending",
          },
          {
            $set: {
              status: "approved",
              reviewedBy: adminEmail,
              reviewedAt: now,
            },
          }
        );

      if (applicationResult.modifiedCount === 0) {
        return sendError(
          res,
          409,
          "Application was already reviewed."
        );
      }

      return res.status(200).json({
        success: true,
        message: "Seller application approved successfully.",
      });
    } catch (error) {
      console.error("Approve seller application error:", error);

      return sendError(
        res,
        500,
        "Failed to approve seller application."
      );
    }
  }
);

// ==========================================
// REJECT SELLER APPLICATION
// ==========================================

router.patch(
  "/seller-applications/:id/reject",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid application ID.");
      }

      const adminEmail = req.user?.email?.toLowerCase();

      if (!adminEmail) {
        return sendError(res, 401, "Authentication required.");
      }

      const db = getDB();
      const applicationId = new ObjectId(id);

      const application = await db
        .collection<SellerApplication>("sellerApplications")
        .findOne({
          _id: applicationId,
        });

      if (!application) {
        return sendError(res, 404, "Seller application not found.");
      }

      if (application.status !== "pending") {
        return sendError(
          res,
          409,
          "This application has already been reviewed."
        );
      }

      const now = new Date();

      const applicationResult = await db
        .collection<SellerApplication>("sellerApplications")
        .updateOne(
          {
            _id: applicationId,
            status: "pending",
          },
          {
            $set: {
              status: "rejected",
              reviewedBy: adminEmail,
              reviewedAt: now,
            },
          }
        );

      if (applicationResult.modifiedCount === 0) {
        return sendError(
          res,
          409,
          "Application was already reviewed."
        );
      }

      await db.collection("user").updateOne(
        {
          _id: application.userId,
          role: { $ne: "admin" },
        },
        {
          $set: {
            sellerStatus: "rejected",
            updatedAt: now,
          },
        }
      );

      return res.status(200).json({
        success: true,
        message: "Seller application rejected successfully.",
      });
    } catch (error) {
      console.error("Reject seller application error:", error);

      return sendError(
        res,
        500,
        "Failed to reject seller application."
      );
    }
  }
);

// ==========================================
// GET ALL LISTINGS
// ==========================================

router.get("/listings", async (_req: Request, res: Response) => {
  try {
    const db = getDB();

    const listings = await db
      .collection("listings")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({
      success: true,
      message: "Listings fetched successfully.",
      data: listings,
    });
  } catch (error) {
    console.error("Get admin listings error:", error);

    return sendError(res, 500, "Failed to fetch listings.");
  }
});

// ==========================================
// UPDATE LISTING STATUS
// ==========================================

router.patch(
  "/listings/:id/status",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { status } = req.body as { status?: unknown };

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      if (
        typeof status !== "string" ||
        !LISTING_STATUSES.includes(status as ListingStatus)
      ) {
        return sendError(res, 400, "Invalid listing status.");
      }

      const db = getDB();
      const listingId = new ObjectId(id);

      const result = await db.collection("listings").updateOne(
        { _id: listingId },
        {
          $set: {
            status,
            updatedAt: new Date(),
          },
        }
      );

      if (result.matchedCount === 0) {
        return sendError(res, 404, "Listing not found.");
      }

      const updatedListing = await db
        .collection("listings")
        .findOne({ _id: listingId });

      return res.status(200).json({
        success: true,
        message: `Listing status changed to ${status} successfully.`,
        data: updatedListing,
      });
    } catch (error) {
      console.error("Update listing status error:", error);

      return sendError(
        res,
        500,
        "Failed to update listing status."
      );
    }
  }
);

// ==========================================
// UPDATE LISTING
// ==========================================

router.patch(
  "/listings/:id",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      const {
        title,
        description,
        images,
        price,
        categoryId,
        condition,
        location,
        isFeatured,
      } = req.body;

      const updateData: Record<string, unknown> = {};

      const stringFields: Record<string, unknown> = {
        title,
        description,
        categoryId,
        location,
      };

      for (const [key, value] of Object.entries(stringFields)) {
        if (value === undefined) continue;

        if (typeof value !== "string" || !value.trim()) {
          return sendError(
            res,
            400,
            `${key} must be a non-empty string.`
          );
        }

        updateData[key] = value.trim();
      }

      if (images !== undefined) {
        if (
          !Array.isArray(images) ||
          images.length === 0 ||
          !images.every(
            (image: unknown) =>
              typeof image === "string" && image.trim().length > 0
          )
        ) {
          return sendError(res, 400, "Images must be a valid array.");
        }

        updateData.images = images.map((image: string) =>
          image.trim()
        );
      }

      if (price !== undefined) {
        if (
          typeof price !== "number" ||
          !Number.isFinite(price) ||
          price <= 0
        ) {
          return sendError(
            res,
            400,
            "Price must be a positive number."
          );
        }

        updateData.price = price;
      }

      if (condition !== undefined) {
        if (
          typeof condition !== "string" ||
          !LISTING_CONDITIONS.includes(
            condition as ListingCondition
          )
        ) {
          return sendError(res, 400, "Invalid listing condition.");
        }

        updateData.condition = condition;
      }

      if (isFeatured !== undefined) {
        if (typeof isFeatured !== "boolean") {
          return sendError(
            res,
            400,
            "isFeatured must be true or false."
          );
        }

        updateData.isFeatured = isFeatured;
      }

      if (Object.keys(updateData).length === 0) {
        return sendError(
          res,
          400,
          "No valid fields provided for update."
        );
      }

      updateData.updatedAt = new Date();

      const db = getDB();
      const listingId = new ObjectId(id);

      const result = await db.collection("listings").updateOne(
        { _id: listingId },
        { $set: updateData }
      );

      if (result.matchedCount === 0) {
        return sendError(res, 404, "Listing not found.");
      }

      const updatedListing = await db
        .collection("listings")
        .findOne({ _id: listingId });

      return res.status(200).json({
        success: true,
        message: "Listing updated successfully.",
        data: updatedListing,
      });
    } catch (error) {
      console.error("Admin update listing error:", error);

      return sendError(res, 500, "Failed to update listing.");
    }
  }
);

// ==========================================
// DELETE LISTING
// ==========================================

router.delete(
  "/listings/:id",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidId(id)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      const db = getDB();
      const listingId = new ObjectId(id);

      const result = await db.collection("listings").deleteOne({
        _id: listingId,
      });

      if (result.deletedCount === 0) {
        return sendError(res, 404, "Listing not found.");
      }

      return res.status(200).json({
        success: true,
        message: "Listing deleted successfully.",
      });
    } catch (error) {
      console.error("Admin delete listing error:", error);

      return sendError(
        res,
        500,
        "Failed to delete listing."
      );
    }
  }
);

// ==========================================
// GET ADMIN DASHBOARD STATISTICS
// ==========================================

router.get("/stats", async (_req: Request, res: Response) => {
  try {
    const db = getDB();

    const [
      totalUsers,
      totalSellers,
      totalBannedUsers,
      totalSellerApplications,
      pendingSellerApplications,
      approvedSellerApplications,
      rejectedSellerApplications,
      totalListings,
      pendingListings,
      approvedListings,
      rejectedListings,
      soldListings,
      totalOrders,
    ] = await Promise.all([
      db.collection("user").countDocuments(),

      db.collection("user").countDocuments({
        role: "seller",
      }),

      db.collection("user").countDocuments({
        isBanned: true,
      }),

      db.collection("sellerApplications").countDocuments(),

      db.collection("sellerApplications").countDocuments({
        status: "pending",
      }),

      db.collection("sellerApplications").countDocuments({
        status: "approved",
      }),

      db.collection("sellerApplications").countDocuments({
        status: "rejected",
      }),

      db.collection("listings").countDocuments(),

      db.collection("listings").countDocuments({
        status: "pending",
      }),

      db.collection("listings").countDocuments({
        status: "approved",
      }),

      db.collection("listings").countDocuments({
        status: "rejected",
      }),

      db.collection("listings").countDocuments({
        status: "sold",
      }),

      db.collection("orders").countDocuments(),
    ]);

    return res.status(200).json({
      success: true,
      message: "Admin statistics fetched successfully.",
      data: {
        totalUsers,
        totalSellers,
        totalBannedUsers,
        totalSellerApplications,
        pendingSellerApplications,
        approvedSellerApplications,
        rejectedSellerApplications,
        totalListings,
        pendingListings,
        approvedListings,
        rejectedListings,
        soldListings,
        totalOrders,
      },
    });
  } catch (error) {
    console.error("Get admin stats error:", error);

    return sendError(
      res,
      500,
      "Failed to fetch admin statistics."
    );
  }
});

export default router;
