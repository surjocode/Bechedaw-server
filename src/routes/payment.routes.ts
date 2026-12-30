import { Router, type Request, type Response } from "express";
import { ObjectId, type Filter } from "mongodb";
import Stripe from "stripe";

import { getDB } from "../server.js";
import { verifyToken, verifyUser } from "../middleware/auth.middleware.js";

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

type PaymentStatus = "unpaid" | "paid" | "failed" | "refunded";

interface Order {
  _id?: ObjectId;
  buyerId: ObjectId;
  sellerId: ObjectId;
  listingId: ObjectId;
  amount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  shippingAddress: string;
  stripeSessionId?: string;
  usdAmount?: number;
  exchangeRate?: number;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

interface User {
  _id: ObjectId;
  email: string;
  role?: string;
  isBanned?: boolean;
}

interface Listing {
  _id: ObjectId;
  title: string;
  status: "pending" | "approved" | "rejected" | "sold" | "active";
}

interface PaymentRecord {
  orderId: ObjectId;
  transactionId: string;
  amount: number;
  method: "stripe";
  status: "paid";
  gatewayResponse: {
    eventId: string;
    sessionId: string;
    paymentIntentId: string | null;
    currency: string;
  };
  createdAt: Date;
}

// ==========================================
// STRIPE CONFIGURATION
// ==========================================

function getStripe(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is missing from .env");
  }

  return new Stripe(secretKey);
}

// ==========================================
// ERROR HELPER
// ==========================================

function sendError(res: Response, status: number, message: string) {
  return res.status(status).json({
    success: false,
    message,
  });
}

// ==========================================
// EXISTING CHECKOUT SESSION RESPONSE
// ==========================================

function sendCheckoutSession(
  res: Response,
  session: Stripe.Checkout.Session,
  orderId: string,
  bdtAmount: number,
  usdAmount: number,
  exchangeRate: number,
) {
  if (!session.url) {
    return sendError(res, 500, "Unable to retrieve Stripe Checkout URL.");
  }

  return res.status(200).json({
    success: true,
    message: "Stripe Checkout Session reused successfully.",
    data: {
      checkoutUrl: session.url,
      sessionId: session.id,
      orderId,
      bdtAmount,
      usdAmount,
      exchangeRate,
      currency: "USD",
    },
  });
}

// ==========================================
// CREATE STRIPE CHECKOUT SESSION
// BUYER ONLY
// ==========================================

router.post(
  "/create-checkout-session",
  verifyToken,
  verifyUser,
  async (req: Request, res: Response) => {
    try {
      const buyerEmail = req.user?.email?.toLowerCase();

      if (!buyerEmail) {
        return sendError(res, 401, "Buyer authentication required.");
      }

      const { orderId } = req.body as {
        orderId?: unknown;
      };

      if (typeof orderId !== "string" || !/^[0-9a-fA-F]{24}$/.test(orderId)) {
        return sendError(res, 400, "Invalid order ID.");
      }

      const exchangeRate = Number(process.env.USD_TO_BDT_RATE);

      if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
        return sendError(res, 500, "A valid USD_TO_BDT_RATE is required.");
      }

      const clientURL = process.env.CLIENT_URL;

      if (!clientURL) {
        return sendError(res, 500, "CLIENT_URL is missing from .env.");
      }

      const db = getDB();

      const usersCollection = db.collection<User>("user");
      const ordersCollection = db.collection<Order>("orders");
      const listingsCollection = db.collection<Listing>("listings");

      // Find the authenticated buyer
      const buyer = await usersCollection.findOne({
        email: buyerEmail,
        role: "user",
        isBanned: { $ne: true },
      });

      if (!buyer) {
        return sendError(res, 403, "Active buyer account not found.");
      }

      const objectOrderId = new ObjectId(orderId);

      // Find this buyer's own order
      const order = await ordersCollection.findOne({
        _id: objectOrderId,
        buyerId: buyer._id,
      });

      if (!order) {
        return sendError(res, 404, "Order not found.");
      }

      if (order.status !== "pending" || order.paymentStatus !== "unpaid") {
        return sendError(res, 400, "This order is not available for payment.");
      }

      if (!Number.isSafeInteger(order.amount) || order.amount <= 0) {
        return sendError(res, 400, "Invalid order amount.");
      }

      // Check that the listing is still available
      const listing = await listingsCollection.findOne({
        _id: order.listingId,
        status: { $in: ["approved", "active"] },
      });

      if (!listing) {
        return sendError(res, 409, "This listing is no longer available.");
      }

      // Convert BDT to USD cents
      const usdAmount = Math.round((order.amount / exchangeRate) * 100);

      if (!Number.isSafeInteger(usdAmount) || usdAmount < 50) {
        return sendError(
          res,
          400,
          "Payment amount is below the minimum Stripe charge.",
        );
      }

      const stripe = getStripe();

      // ==========================================
      // REUSE EXISTING CHECKOUT SESSION
      // ==========================================

      if (order.stripeSessionId) {
        const existingSession = await stripe.checkout.sessions.retrieve(
          order.stripeSessionId,
        );

        // Reuse an active Checkout Session
        if (existingSession.status === "open" && existingSession.url) {
          return sendCheckoutSession(
            res,
            existingSession,
            orderId,
            order.amount,
            order.usdAmount ?? usdAmount,
            order.exchangeRate ?? exchangeRate,
          );
        }

        // Do not create another session while
        // the completed payment webhook is processing.
        if (existingSession.status === "complete") {
          return sendError(
            res,
            409,
            "Payment session is already completed. Please wait for payment confirmation.",
          );
        }

        // If expired, continue and create a new session.
      }

      // ==========================================
      // CREATE NEW STRIPE CHECKOUT SESSION
      // ==========================================

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: buyerEmail,

        line_items: [
          {
            price_data: {
              currency: "usd",
              product_data: {
                name: listing.title,
                description: `BazarLoop order ${orderId}`,
              },
              unit_amount: usdAmount,
            },
            quantity: 1,
          },
        ],

        metadata: {
          orderId,
          buyerEmail,
          bdtAmount: String(order.amount),
          usdAmount: String(usdAmount),
          exchangeRate: String(exchangeRate),
        },

        success_url: `${clientURL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,

        cancel_url: `${clientURL}/payment/cancel?order_id=${orderId}`,
      });

      if (!session.url) {
        return sendError(res, 500, "Unable to create Stripe Checkout URL.");
      }

      // ==========================================
      // SAVE SESSION WITH CONDITIONAL UPDATE
      // ==========================================

      const previousSessionFilter: Filter<Order> = order.stripeSessionId
        ? {
            stripeSessionId: order.stripeSessionId,
          }
        : {
            stripeSessionId: { $exists: false },
          };

      const updateResult = await ordersCollection.updateOne(
        {
          _id: objectOrderId,
          buyerId: buyer._id,
          status: "pending",
          paymentStatus: "unpaid",
          ...previousSessionFilter,
        },
        {
          $set: {
            stripeSessionId: session.id,
            usdAmount,
            exchangeRate,
            updatedAt: new Date(),
          },
        },
      );

      // ==========================================
      // HANDLE CONCURRENT CHECKOUT REQUESTS
      // ==========================================

      if (updateResult.matchedCount === 0) {
        const latestOrder = await ordersCollection.findOne({
          _id: objectOrderId,
          buyerId: buyer._id,
        });

        if (
          latestOrder?.stripeSessionId &&
          latestOrder.status === "pending" &&
          latestOrder.paymentStatus === "unpaid"
        ) {
          const winningSession = await stripe.checkout.sessions.retrieve(
            latestOrder.stripeSessionId,
          );

          if (winningSession.status === "open" && winningSession.url) {
            return sendCheckoutSession(
              res,
              winningSession,
              orderId,
              latestOrder.amount,
              latestOrder.usdAmount ?? usdAmount,
              latestOrder.exchangeRate ?? exchangeRate,
            );
          }

          if (winningSession.status === "complete") {
            return sendError(
              res,
              409,
              "Payment session is already completed. Please wait for confirmation.",
            );
          }
        }

        return sendError(res, 409, "Order status changed. Please try again.");
      }

      // ==========================================
      // SUCCESS RESPONSE
      // ==========================================

      return res.status(200).json({
        success: true,
        message: "Stripe Checkout Session created successfully.",
        data: {
          checkoutUrl: session.url,
          sessionId: session.id,
          orderId,
          bdtAmount: order.amount,
          usdAmount,
          exchangeRate,
          currency: "USD",
        },
      });
    } catch (error) {
      console.error("Create Stripe Checkout error:", error);

      return sendError(res, 500, "Failed to create Stripe Checkout Session.");
    }
  },
);

// ==========================================
// STRIPE WEBHOOK
// ==========================================

router.post("/webhook", async (req: Request, res: Response) => {
  try {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error("STRIPE_WEBHOOK_SECRET is missing.");

      return sendError(res, 500, "Stripe webhook configuration is missing.");
    }

    const signature = req.headers["stripe-signature"];

    if (!signature || Array.isArray(signature)) {
      return sendError(res, 400, "Missing Stripe signature.");
    }

    if (!Buffer.isBuffer(req.body)) {
      return sendError(res, 400, "Invalid webhook request body.");
    }

    const stripe = getStripe();

    let event: Stripe.Event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        signature,
        webhookSecret,
      );
    } catch (error) {
      console.error("Stripe signature verification failed:", error);

      return sendError(res, 400, "Invalid Stripe webhook signature.");
    }

    // Process only completed Checkout Sessions
    if (event.type !== "checkout.session.completed") {
      return res.status(200).json({
        received: true,
        message: "Event received. No action required.",
      });
    }

    const session = event.data.object as Stripe.Checkout.Session;

    if (session.payment_status !== "paid") {
      return res.status(200).json({
        received: true,
        message: "Checkout session is not paid yet.",
      });
    }

    const orderId = session.metadata?.orderId;
    const buyerEmail = session.metadata?.buyerEmail?.toLowerCase();

    if (!orderId || !/^[0-9a-fA-F]{24}$/.test(orderId) || !buyerEmail) {
      return sendError(
        res,
        400,
        "Invalid order information in Stripe session.",
      );
    }

    if (
      session.currency !== "usd" ||
      !Number.isSafeInteger(session.amount_total) ||
      session.amount_total === null ||
      session.amount_total <= 0
    ) {
      return sendError(res, 400, "Invalid Stripe payment amount or currency.");
    }

    const db = getDB();

    const usersCollection = db.collection<User>("user");
    const ordersCollection = db.collection<Order>("orders");
    const listingsCollection = db.collection<Listing>("listings");
    const paymentsCollection = db.collection<PaymentRecord>("payments");

    const objectOrderId = new ObjectId(orderId);

    const buyer = await usersCollection.findOne({
      email: buyerEmail,
      role: "user",
    });

    if (!buyer) {
      return sendError(res, 404, "Buyer account not found.");
    }

    const order = await ordersCollection.findOne({
      _id: objectOrderId,
      buyerId: buyer._id,
    });

    if (!order) {
      return sendError(res, 404, "Order not found.");
    }

    // Verify Checkout Session ownership
    if (order.stripeSessionId !== session.id) {
      return sendError(res, 400, "Stripe session does not match this order.");
    }

    // Verify the amount using the saved order data
    if (
      order.usdAmount !== session.amount_total ||
      !Number.isSafeInteger(order.amount) ||
      order.amount <= 0
    ) {
      return sendError(res, 400, "Payment amount does not match the order.");
    }

    // Allow safe webhook retries after successful confirmation
    const alreadyPaid =
      order.status === "confirmed" && order.paymentStatus === "paid";

    if (!alreadyPaid) {
      if (order.status !== "pending" || order.paymentStatus !== "unpaid") {
        return sendError(
          res,
          400,
          "Order is not eligible for payment confirmation.",
        );
      }

      const now = new Date();

      const updateResult = await ordersCollection.updateOne(
        {
          _id: objectOrderId,
          buyerId: buyer._id,
          stripeSessionId: session.id,
          status: "pending",
          paymentStatus: "unpaid",
        },
        {
          $set: {
            paymentStatus: "paid",
            status: "confirmed",
            paidAt: now,
            updatedAt: now,
          },
        },
      );

      if (updateResult.matchedCount === 0) {
        const latestOrder = await ordersCollection.findOne({
          _id: objectOrderId,
          buyerId: buyer._id,
          paymentStatus: "paid",
          status: "confirmed",
        });

        if (!latestOrder) {
          return sendError(res, 409, "Order could not be confirmed.");
        }
      }
    }

    // Mark the purchased listing as sold
    await listingsCollection.updateOne(
      {
        _id: order.listingId,
        status: { $in: ["approved", "active"] },
      },
      {
        $set: {
          status: "sold",
          updatedAt: new Date(),
        },
      },
    );

    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : (session.payment_intent?.id ?? null);

    const transactionId = paymentIntentId ?? session.id;

    const paymentRecord: PaymentRecord = {
      orderId: objectOrderId,
      transactionId,
      amount: order.amount,
      method: "stripe",
      status: "paid",
      gatewayResponse: {
        eventId: event.id,
        sessionId: session.id,
        paymentIntentId,
        currency: session.currency,
      },
      createdAt: new Date(),
    };

    // Prevent duplicate payment records on webhook retries
    await paymentsCollection.updateOne(
      { transactionId },
      {
        $setOnInsert: paymentRecord,
      },
      { upsert: true },
    );

    console.log(`Payment confirmed successfully for order: ${orderId}`);

    return res.status(200).json({
      received: true,
      success: true,
      message: "Payment confirmed successfully.",
    });
  } catch (error) {
    console.error("Stripe webhook error:", error);

    return sendError(res, 500, "Failed to process Stripe webhook.");
  }
});

export default router;
