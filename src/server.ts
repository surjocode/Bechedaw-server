
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { MongoClient, type Db } from "mongodb";

import equipmentRoutes from "./routes/equipment.routes.js";
import categoryRoutes from "./routes/category.routes.js";
import favoriteRoutes from "./routes/favorite.routes.js";
import userRoutes from "./routes/user.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import uploadRoutes from "./routes/upload.routes.js";
import rentalRoutes from "./routes/rental.routes.js";
import paymentRoutes from "./routes/payment.routes.js";

// ==========================================
// ENVIRONMENT CONFIGURATION
// ==========================================

dotenv.config();

const app = express();

const PORT = Number(process.env.PORT ?? 5000);
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || "bechedaw";
const CLIENT_URL = process.env.CLIENT_URL;

if (!MONGODB_URI) {
  throw new Error("MONGODB_URI is missing.");
}

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("PORT must be a valid port number.");
}

if (!CLIENT_URL) {
  throw new Error("CLIENT_URL is missing.");
}

// ==========================================
// MONGODB CONFIGURATION
// ==========================================

const client = new MongoClient(MONGODB_URI);

let db: Db | null = null;
let connectionPromise: Promise<Db> | null = null;

// ==========================================
// CONNECT TO MONGODB
// ==========================================

export async function connectToMongoDB(): Promise<Db> {
  if (db) {
    return db;
  }

  if (!connectionPromise) {
    connectionPromise = (async () => {
      await client.connect();

      db = client.db(DB_NAME);

      console.log("Successfully connected to MongoDB!");

      // Get existing collections
      const collections = await db
        .listCollections({}, { nameOnly: true })
        .toArray();

      // Ensure listings collection exists
      const listingsExists = collections.some(
        (collection) => collection.name === "listings"
      );

      if (!listingsExists) {
        await db.createCollection("listings");
        console.log("Listings collection created!");
      } else {
        console.log("Listings collection already exists!");
      }

      // Ensure categories collection exists
      const categoriesExists = collections.some(
        (collection) => collection.name === "categories"
      );

      if (!categoriesExists) {
        await db.createCollection("categories");
        console.log("Categories collection created!");
      } else {
        console.log("Categories collection already exists!");
      }

      return db;
    })().catch((error) => {
      connectionPromise = null;
      throw error;
    });
  }

  return connectionPromise;
}

// ==========================================
// GET DATABASE INSTANCE
// ==========================================

export function getDB(): Db {
  if (!db) {
    throw new Error("Database is not connected.");
  }

  return db;
}

// ==========================================
// GET MONGODB CLIENT
// ==========================================

export function getMongoClient(): MongoClient {
  return client;
}

// ==========================================
// MIDDLEWARES
// ==========================================

// CORS Middleware
app.use(
  cors({
    origin: CLIENT_URL,
    credentials: true,
  })
);

// ==========================================
// STRIPE WEBHOOK RAW BODY MIDDLEWARE
// IMPORTANT: Must be before express.json()
// ==========================================

app.use(
  "/api/payments/webhook",
  express.raw({ type: "application/json" })
);

// ==========================================
// JSON MIDDLEWARE
// ==========================================

app.use(express.json());

// ==========================================
// DATABASE CONNECTION MIDDLEWARE
// ==========================================

app.use(async (_req, _res, next) => {
  try {
    await connectToMongoDB();
    next();
  } catch (error) {
    console.error("Database connection failed:", error);
    next(error);
  }
});

// ==========================================
// PUBLIC ROUTES
// ==========================================

app.get("/", (_req, res) => {
  res.status(200).send("Bechedaw API is running!");
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Bechedaw Server is healthy.",
  });
});

// ==========================================
// API ROUTES
// ==========================================

// Temporary routes reused from Rentora.
// These will be adapted to the Bechedaw marketplace.

app.use("/api/listings", equipmentRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/favorites", favoriteRoutes);
app.use("/api/users", userRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/rentals", rentalRoutes);
app.use("/api/payments", paymentRoutes);

// ==========================================
// NOT FOUND HANDLER
// ==========================================

app.use((_req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found.",
  });
});

// ==========================================
// ERROR HANDLER
// ==========================================

app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error("API Error:", error);

    res.status(500).json({
      success: false,
      message: "Internal server error.",
    });
  }
);

// ==========================================
// EXPORT EXPRESS APP FOR VERCEL
// ==========================================

export default app;

// ==========================================
// LOCAL DEVELOPMENT SERVER
// ==========================================

if (process.env.NODE_ENV !== "production") {
  async function startServer(): Promise<void> {
    try {
      await connectToMongoDB();

      app.listen(PORT, () => {
        console.log(`Bechedaw server running on port ${PORT}.`);
      });
    } catch (error) {
      console.error("Server startup failed:", error);

      await client.close().catch(() => undefined);

      process.exit(1);
    }
  }

  startServer();
}
