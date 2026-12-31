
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
  sellerId?: unknown;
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

function toObjectId(value: unknown): ObjectId | null {
  if (value instanceof ObjectId) {
    return value;
  }

  if (isValidObjectId(value)) {
    return new ObjectId(value);
  }

  return null;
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

      const buyerId = toObjectId(buyer._id);

      if (!buyerId) {
        console.error("Invalid buyer ID:", buyer._id);

        return sendError(
          res,
          500,
          "Buyer account information is invalid."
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

      // Validate listing seller ID.
      const sellerId = toObjectId(listing.sellerId);

      if (!sellerId) {
        console.error("Invalid listing seller information:", {
          listingId: listing._id,
          listingTitle: listing.title,
          sellerId: listing.sellerId,
        });

        return sendError(
          res,
          500,
          "Listing seller information is missing or invalid."
        );
      }

      // Prevent buying own listing.
      if (sellerId.equals(buyerId)) {
        return sendError(
          res,
          403,
          "You cannot purchase your own listing."
        );
      }

      if (
        typeof listing.price !== "number" ||
        !Number.isFinite(listing.price) ||
        listing.price <= 0
      ) {
        return sendError(
          res,
          400,
          "Listing price is invalid."
        );
      }

      // Prevent duplicate active or completed orders.
      const existingOrder = await db
        .collection<Order>("orders")
        .findOne({
          listingId: objectId,
          status: {
            $in: [
              "pending",
              "confirmed",
              "shipped",
              "delivered",
            ],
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
        buyerId,
        sellerId,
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

      return sendError(
        res,
        500,
        "Failed to create order."
      );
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
        return sendError(
          res,
          403,
          "Active buyer account required."
        );
      }

      const buyerId = toObjectId(buyer._id);

      if (!buyerId) {
        return sendError(
          res,
          500,
          "Buyer account information is invalid."
        );
      }

      const orders = await db
        .collection<Order>("orders")
        .aggregate([
          {
            $match: {
              buyerId,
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

      return sendError(
        res,
        500,
        "Failed to fetch your orders."
      );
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

      const sellerId = toObjectId(seller._id);

      if (!sellerId) {
        return sendError(
          res,
          500,
          "Seller account information is invalid."
        );
      }

      const orders = await db
        .collection<Order>("orders")
        .aggregate([
          {
            $match: {
              sellerId,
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

      return sendError(
        res,
        500,
        "Failed to fetch seller orders."
      );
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

      const sellerId = toObjectId(seller._id);

      if (!sellerId) {
        return sendError(
          res,
          500,
          "Seller account information is invalid."
        );
      }

      if (!["shipped", "delivered"].includes(status)) {
        return sendError(
          res,
          400,
          "Sellers can only mark orders as shipped or delivered."
        );
      }

      const orderId = new ObjectId(id);

      const order = await db
        .collection<Order>("orders")
        .findOne({
          _id: orderId,
          sellerId,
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
            _id: orderId,
            sellerId,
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

      return sendError(
        res,
        500,
        "Failed to update order status."
      );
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

      return sendError(
        res,
        500,
        "Failed to fetch all orders."
      );
    }
  }
);


 // ==========================================
 // REPAIR CANON DSLR LISTING SELLER ID
 // TEMPORARY ADMIN ONLY
 // ==========================================

router.patch(
  "/repair-canon-seller",
  verifyToken,
  verifyAdmin,
  async (_req: Request, res: Response) => {
    try {
      const db = getDB();

      const listingId = new ObjectId(
        "6b32435a6f2e2b3b8b3ef48f"
      );

      const sellerId = new ObjectId(
        "6b3286c304d6a85b0220951e"
      );

      // Confirm the seller exists and is approved.
      const seller = await db.collection("user").findOne({
        _id: sellerId,
        role: "seller",
        sellerStatus: "approved",
        isBanned: { $ne: true },
      });

      if (!seller) {
        return sendError(
          res,
          404,
          "Approved seller account not found."
        );
      }

      // Update only the specified listing.
      const result = await db.collection("listings").updateOne(
        {
          _id: listingId,
          title: "Canon DSLR Camera",
        },
        {
          $set: {
            sellerId,
            updatedAt: new Date(),
          },
        }
      );

      if (result.matchedCount === 0) {
        return sendError(
          res,
          404,
          "Canon DSLR Camera listing not found."
        );
      }

      const updatedListing = await db
        .collection("listings")
        .findOne({ _id: listingId });

      return res.status(200).json({
        success: true,
        message: "Listing seller information repaired.",
        data: updatedListing,
      });
    } catch (error) {
      console.error("Repair listing seller error:", error);

      return sendError(
        res,
        500,
        "Failed to repair listing seller information."
      );
    }
  }
);


export default router;
