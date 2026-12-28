
import { Router, type Request, type Response } from "express";
import { ObjectId } from "mongodb";

import { getDB } from "../server.js";
import {
  verifyToken,
  verifyUser,
  verifySeller,
  verifyAdmin,
} from "../middleware/auth.middleware.js";

const router = Router();

// ==========================================
// TYPES
// ==========================================

type OrderStatus =
  | "pending"
  | "confirmed"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "refunded";

type PaymentStatus =
  | "unpaid"
  | "paid"
  | "failed"
  | "refunded";

interface Listing {
  _id: ObjectId;
  title: string;
  price: number;
  sellerId: ObjectId;
  status: string;
}

interface Order {
  _id?: ObjectId;
  buyerId: ObjectId;
  sellerId: ObjectId;
  listingId: ObjectId;
  amount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  shippingAddress: string;
  createdAt: Date;
  updatedAt: Date;
}

// ==========================================
// HELPERS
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

function isValidObjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-fA-F]{24}$/.test(value)
  );
}

function isOrderStatus(value: unknown): value is OrderStatus {
  return [
    "pending",
    "confirmed",
    "shipped",
    "delivered",
    "cancelled",
    "refunded",
  ].includes(value as string);
}

// ==========================================
// CREATE ORDER
// BUYER ONLY
// ==========================================

router.post(
  "/",
  verifyToken,
  verifyUser,
  async (req: Request, res: Response) => {
    try {
      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const { listingId, shippingAddress } = req.body as {
        listingId?: unknown;
        shippingAddress?: unknown;
      };

      if (!isValidObjectId(listingId)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      if (
        typeof shippingAddress !== "string" ||
        shippingAddress.trim().length < 5 ||
        shippingAddress.trim().length > 500
      ) {
        return sendError(
          res,
          400,
          "Please provide a valid shipping address."
        );
      }

      const db = getDB();

      const buyer = await db.collection("user").findOne({
        email,
        role: "user",
        isBanned: { $ne: true },
      });

      if (!buyer) {
        return sendError(
          res,
          403,
          "Only active buyer accounts can create orders."
        );
      }

      const objectId = new ObjectId(listingId);

      const listing = await db
        .collection<Listing>("listings")
        .findOne({
          _id: objectId,
          status: { $in: ["approved", "active"] },
        });

      if (!listing) {
        return sendError(
          res,
          404,
          "Listing not found or unavailable."
        );
      }

      if (listing.sellerId.equals(buyer._id as ObjectId)) {
        return sendError(
          res,
          403,
          "You cannot purchase your own listing."
        );
      }

      // Prevent duplicate active orders for a single listing.
      const existingOrder = await db
        .collection<Order>("orders")
        .findOne({
          listingId: objectId,
          status: {
            $in: ["pending", "confirmed", "shipped", "delivered"],
          },
        });

      if (existingOrder) {
        return sendError(
          res,
          409,
          "This listing already has an active or completed order."
        );
      }

      const now = new Date();

      const newOrder: Order = {
        buyerId: buyer._id as ObjectId,
        sellerId: listing.sellerId,
        listingId: objectId,
        amount: listing.price,
        status: "pending",
        paymentStatus: "unpaid",
        shippingAddress: shippingAddress.trim(),
        createdAt: now,
        updatedAt: now,
      };

      const result = await db
        .collection<Order>("orders")
        .insertOne(newOrder);

      return res.status(201).json({
        success: true,
        message: "Order created. Please complete payment.",
        data: {
          _id: result.insertedId,
          ...newOrder,
        },
      });
    } catch (error) {
      console.error("Create order error:", error);

      return sendError(res, 500, "Failed to create order.");
    }
  }
);

// ==========================================
// GET BUYER'S ORDERS
// BUYER ONLY
// ==========================================

router.get(
  "/my",
  verifyToken,
  verifyUser,
  async (req: Request, res: Response) => {
    try {
      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const db = getDB();

      const buyer = await db.collection("user").findOne({
        email,
        role: "user",
        isBanned: { $ne: true },
      });

      if (!buyer) {
        return sendError(res, 403, "Active buyer account required.");
      }

      const orders = await db
        .collection<Order>("orders")
        .aggregate([
          {
            $match: {
              buyerId: buyer._id,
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
            $sort: {
              createdAt: -1,
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Your orders fetched successfully.",
        data: orders,
      });
    } catch (error) {
      console.error("Get buyer orders error:", error);

      return sendError(res, 500, "Failed to fetch your orders.");
    }
  }
);

// ==========================================
// GET SELLER'S ORDERS
// APPROVED SELLER ONLY
// ==========================================

router.get(
  "/seller",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const db = getDB();

      const seller = await db.collection("user").findOne({
        email,
        role: "seller",
        sellerStatus: "approved",
        isBanned: { $ne: true },
      });

      if (!seller) {
        return sendError(
          res,
          403,
          "Approved seller account required."
        );
      }

      const orders = await db
        .collection<Order>("orders")
        .aggregate([
          {
            $match: {
              sellerId: seller._id,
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
            $sort: {
              createdAt: -1,
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Seller orders fetched successfully.",
        data: orders,
      });
    } catch (error) {
      console.error("Get seller orders error:", error);

      return sendError(res, 500, "Failed to fetch seller orders.");
    }
  }
);

// ==========================================
// UPDATE ORDER STATUS
// SELLER ONLY
// ==========================================

router.patch(
  "/:id/status",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidObjectId(id)) {
        return sendError(res, 400, "Invalid order ID.");
      }

      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const { status } = req.body as {
        status?: unknown;
      };

      if (!isOrderStatus(status)) {
        return sendError(res, 400, "Invalid order status.");
      }

      const db = getDB();

      const seller = await db.collection("user").findOne({
        email,
        role: "seller",
        sellerStatus: "approved",
        isBanned: { $ne: true },
      });

      if (!seller) {
        return sendError(
          res,
          403,
          "Approved seller account required."
        );
      }

      if (!["shipped", "delivered"].includes(status)) {
        return sendError(
          res,
          400,
          "Sellers can only mark orders as shipped or delivered."
        );
      }

      const order = await db.collection<Order>("orders").findOne({
        _id: new ObjectId(id),
        sellerId: seller._id as ObjectId,
      });

      if (!order) {
        return sendError(
          res,
          404,
          "Order not found or you do not own this order."
        );
      }

      if (order.paymentStatus !== "paid") {
        return sendError(
          res,
          400,
          "Order must be paid before fulfillment."
        );
      }

      const allowedTransition =
        (status === "shipped" && order.status === "confirmed") ||
        (status === "delivered" && order.status === "shipped");

      if (!allowedTransition) {
        return sendError(
          res,
          400,
          "Invalid order status transition."
        );
      }

      const result = await db
        .collection<Order>("orders")
        .updateOne(
          {
            _id: new ObjectId(id),
            sellerId: seller._id as ObjectId,
            status: order.status,
          },
          {
            $set: {
              status,
              updatedAt: new Date(),
            },
          }
        );

      if (result.modifiedCount === 0) {
        return sendError(
          res,
          409,
          "Order status changed. Please refresh and try again."
        );
      }

      return res.status(200).json({
        success: true,
        message: `Order marked as ${status}.`,
      });
    } catch (error) {
      console.error("Update order status error:", error);

      return sendError(res, 500, "Failed to update order status.");
    }
  }
);

// ==========================================
// GET ALL ORDERS
// ADMIN ONLY
// ==========================================

router.get(
  "/admin",
  verifyToken,
  verifyAdmin,
  async (_req: Request, res: Response) => {
    try {
      const db = getDB();

      const orders = await db
        .collection<Order>("orders")
        .aggregate([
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
            $sort: {
              createdAt: -1,
            },
          },
        ])
        .toArray();

      return res.status(200).json({
        success: true,
        message: "All orders fetched successfully.",
        data: orders,
      });
    } catch (error) {
      console.error("Get admin orders error:", error);

      return sendError(res, 500, "Failed to fetch all orders.");
    }
  }
);

export default router;
