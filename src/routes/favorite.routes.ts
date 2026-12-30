
import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";

import { getDB } from "../server.js";
import { verifyToken, verifyUser } from "../middleware/auth.middleware.js";

const router = Router();

// ==========================================
// TYPES
// ==========================================

interface WishlistItem {
  userId: ObjectId;
  listingId: ObjectId;
  createdAt: Date;
}

// ==========================================
// HELPERS
// ==========================================

const getUserEmail = (req: Request): string | null => {
  const email = req.user?.email;

  return typeof email === "string" && email.trim()
    ? email.trim().toLowerCase()
    : null;
};

const isValidObjectId = (id: unknown): id is string =>
  typeof id === "string" && ObjectId.isValid(id);

// ==========================================
// PROTECT WISHLIST ROUTES
// ==========================================

router.use(verifyToken, verifyUser);

// ==========================================
// ADD LISTING TO WISHLIST
// ==========================================

router.post("/", async (req: Request, res: Response) => {
  try {
    const { listingId } = req.body as {
      listingId?: unknown;
    };

    if (!isValidObjectId(listingId)) {
      return res.status(400).json({
        success: false,
        message: "A valid listing ID is required.",
      });
    }

    const email = getUserEmail(req);

    if (!email) {
      return res.status(401).json({
        success: false,
        message: "User authentication required.",
      });
    }

    const db = getDB();

    // Allow active buyers and sellers.
    // Admin and banned accounts cannot use wishlist.
    const user = await db.collection("user").findOne({
      email,
      role: { $in: ["user", "seller"] },
      isBanned: { $ne: true },
    });

    if (!user) {
      return res.status(403).json({
        success: false,
        message: "Only active buyer and seller accounts can use the wishlist.",
      });
    }

    const objectId = new ObjectId(listingId);

    // Check whether listing exists and is available.
    const listing = await db.collection("listings").findOne({
      _id: objectId,
      status: { $in: ["approved", "active"] },
    });

    if (!listing) {
      return res.status(404).json({
        success: false,
        message: "Listing not found or unavailable.",
      });
    }

    const wishlistCollection =
      db.collection<WishlistItem>("wishlist");

    // Prevent duplicate wishlist entries.
    const existingItem = await wishlistCollection.findOne({
      userId: user._id,
      listingId: objectId,
    });

    if (existingItem) {
      return res.status(409).json({
        success: false,
        message: "Listing is already in your wishlist.",
      });
    }

    const newItem: WishlistItem = {
      userId: user._id as ObjectId,
      listingId: objectId,
      createdAt: new Date(),
    };

    const result = await wishlistCollection.insertOne(newItem);

    return res.status(201).json({
      success: true,
      message: "Listing added to wishlist successfully.",
      data: {
        _id: result.insertedId,
        ...newItem,
      },
    });
  } catch (error) {
    console.error("Add wishlist error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to add listing to wishlist.",
    });
  }
});

// ==========================================
// GET MY WISHLIST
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

    const user = await db.collection("user").findOne({
      email,
      role: { $in: ["user", "seller"] },
      isBanned: { $ne: true },
    });

    if (!user) {
      return res.status(403).json({
        success: false,
        message: "Only active buyer and seller accounts can view the wishlist.",
      });
    }

    const wishlist = await db
      .collection<WishlistItem>("wishlist")
      .aggregate([
        {
          $match: {
            userId: user._id,
          },
        },
        {
          $lookup: {
            from: "listings",
            localField: "listingId",
            foreignField: "_id",
            as: "listing",
          },
        },
        {
          $unwind: "$listing",
        },
        {
          $match: {
            "listing.status": {
              $in: ["approved", "active"],
            },
          },
        },
        {
          $sort: {
            createdAt: -1,
          },
        },
      ])
      .toArray();

    return res.status(200).json({
      success: true,
      message: "Wishlist fetched successfully.",
      data: wishlist,
    });
  } catch (error) {
    console.error("Get wishlist error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch wishlist.",
    });
  }
});

// ==========================================
// REMOVE LISTING FROM WISHLIST
// ==========================================

router.delete(
  "/:listingId",
  async (req: Request, res: Response) => {
    try {
      const { listingId } = req.params;

      if (!isValidObjectId(listingId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid listing ID.",
        });
      }

      const email = getUserEmail(req);

      if (!email) {
        return res.status(401).json({
          success: false,
          message: "User authentication required.",
        });
      }

      const db = getDB();

      const user = await db.collection("user").findOne({
        email,
        role: { $in: ["user", "seller"] },
        isBanned: { $ne: true },
      });

      if (!user) {
        return res.status(403).json({
          success: false,
          message: "Only active buyer and seller accounts can modify the wishlist.",
        });
      }

      const result = await db
        .collection<WishlistItem>("wishlist")
        .deleteOne({
          userId: user._id as ObjectId,
          listingId: new ObjectId(listingId),
        });

      if (result.deletedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Wishlist item not found.",
        });
      }

      return res.status(200).json({
        success: true,
        message: "Listing removed from wishlist successfully.",
      });
    } catch (error) {
      console.error("Remove wishlist error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to remove listing from wishlist.",
      });
    }
  }
);

export default router;
