
import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";

import { getDB } from "../server.js";
import {
  verifyToken,
  verifyUser,
} from "../middleware/auth.middleware.js";

const router = Router();

// ==========================================
// TYPES
// ==========================================

interface Order {
  _id: ObjectId;
  buyerId: ObjectId;
  sellerId: ObjectId;
  listingId: ObjectId;
  status: string;
  paymentStatus: string;
}

interface Review {
  _id?: ObjectId;
  orderId: ObjectId;
  reviewerId: ObjectId;
  sellerId: ObjectId;
  listingId: ObjectId;
  rating: number;
  comment: string;
  createdAt: Date;
}

// ==========================================
// ERROR HELPER
// ==========================================

function sendError(
  res: Response,
  status: number,
  message: string
) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// ==========================================
// AUTHENTICATION
// BUYER ONLY
// ==========================================

router.use(verifyToken, verifyUser);

// ==========================================
// CREATE REVIEW
// ==========================================

router.post(
  "/",
  async (req: Request, res: Response) => {
    try {
      const buyerEmail = req.user?.email?.toLowerCase();

      if (!buyerEmail) {
        return sendError(
          res,
          401,
          "Buyer authentication required."
        );
      }

      const { orderId, rating, comment } = req.body as {
        orderId?: unknown;
        rating?: unknown;
        comment?: unknown;
      };

      // Validate order ID
      if (
        typeof orderId !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(orderId)
      ) {
        return sendError(res, 400, "Invalid order ID.");
      }

      // Validate rating
      if (
        typeof rating !== "number" ||
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5
      ) {
        return sendError(
          res,
          400,
          "Rating must be an integer between 1 and 5."
        );
      }

      // Validate comment
      if (
        typeof comment !== "string" ||
        comment.trim().length < 5 ||
        comment.trim().length > 1000
      ) {
        return sendError(
          res,
          400,
          "Review comment must be between 5 and 1000 characters."
        );
      }

      const db = getDB();

      const usersCollection = db.collection("user");
      const ordersCollection = db.collection<Order>("orders");
      const reviewsCollection = db.collection<Review>("reviews");

      // Find active buyer
      const buyer = await usersCollection.findOne({
        email: buyerEmail,
        role: "user",
        isBanned: { $ne: true },
      });

      if (!buyer) {
        return sendError(
          res,
          403,
          "Active buyer account not found."
        );
      }

      const objectOrderId = new ObjectId(orderId);

      // Find buyer's own order
      const order = await ordersCollection.findOne({
        _id: objectOrderId,
        buyerId: buyer._id,
      });

      if (!order) {
        return sendError(res, 404, "Order not found.");
      }

      // Only delivered orders can be reviewed
      if (
        order.status !== "delivered" ||
        order.paymentStatus !== "paid"
      ) {
        return sendError(
          res,
          400,
          "Only delivered and paid orders can be reviewed."
        );
      }

      // Prevent duplicate reviews
      const existingReview = await reviewsCollection.findOne({
        orderId: objectOrderId,
      });

      if (existingReview) {
        return sendError(
          res,
          409,
          "You have already reviewed this order."
        );
      }

      const review: Review = {
        orderId: objectOrderId,
        reviewerId: buyer._id,
        sellerId: order.sellerId,
        listingId: order.listingId,
        rating,
        comment: comment.trim(),
        createdAt: new Date(),
      };

      await reviewsCollection.insertOne(review);

      return res.status(201).json({
        success: true,
        message: "Review submitted successfully.",
        data: review,
      });
    } catch (error) {
      // Duplicate-key protection
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000
      ) {
        return sendError(
          res,
          409,
          "You have already reviewed this order."
        );
      }

      console.error("Create review error:", error);

      return sendError(
        res,
        500,
        "Failed to submit review."
      );
    }
  }
);

// ==========================================
// GET REVIEWS FOR A LISTING
// ==========================================

router.get(
  "/listing/:listingId",
  async (req: Request, res: Response) => {
    try {
      const { listingId } = req.params;

      if (
        typeof listingId !== "string" ||
        !/^[0-9a-fA-F]{24}$/.test(listingId)
      ) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      const db = getDB();

      const reviews = await db
        .collection<Review>("reviews")
        .aggregate([
          {
            $match: {
              listingId: new ObjectId(listingId),
            },
          },
          {
            $sort: {
              createdAt: -1,
            },
          },
          {
            $lookup: {
              from: "user",
              localField: "reviewerId",
              foreignField: "_id",
              as: "reviewer",
            },
          },
          {
            $unwind: {
              path: "$reviewer",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $project: {
              orderId: 1,
              listingId: 1,
              rating: 1,
              comment: 1,
              createdAt: 1,
              reviewer: {
                name: "$reviewer.name",
                image: "$reviewer.image",
              },
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Listing reviews fetched successfully.",
        data: reviews,
      });
    } catch (error) {
      console.error("Get listing reviews error:", error);

      return sendError(
        res,
        500,
        "Failed to fetch listing reviews."
      );
    }
  }
);

// ==========================================
// GET MY REVIEWS
// ==========================================

router.get(
  "/my",
  async (req: Request, res: Response) => {
    try {
      const buyerEmail = req.user?.email?.toLowerCase();

      if (!buyerEmail) {
        return sendError(
          res,
          401,
          "Buyer authentication required."
        );
      }

      const db = getDB();

      const buyer = await db.collection("user").findOne({
        email: buyerEmail,
        role: "user",
        isBanned: { $ne: true },
      });

      if (!buyer) {
        return sendError(
          res,
          403,
          "Active buyer account not found."
        );
      }

      const reviews = await db
        .collection<Review>("reviews")
        .aggregate([
          {
            $match: {
              reviewerId: buyer._id,
            },
          },
          {
            $sort: {
              createdAt: -1,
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
            $unwind: {
              path: "$listing",
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $project: {
              orderId: 1,
              rating: 1,
              comment: 1,
              createdAt: 1,
              listing: {
                _id: "$listing._id",
                title: "$listing.title",
                images: "$listing.images",
              },
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Your reviews fetched successfully.",
        data: reviews,
      });
    } catch (error) {
      console.error("Get my reviews error:", error);

      return sendError(
        res,
        500,
        "Failed to fetch your reviews."
      );
    }
  }
);

export default router;

