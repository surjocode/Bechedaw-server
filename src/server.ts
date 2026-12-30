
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
import reviewRoutes from "./routes/reviews.routes.js";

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

      const collections = await db
        .listCollections({}, { nameOnly: true })
        .toArray();

      const collectionNames = new Set(
        collections.map((collection) => collection.name)
      );

      const requiredCollections = [
        "listings",
        "categories",
        "orders",
        "payments",
        "reviews",
        "wishlist",
        "sellerApplications",
      ];

      for (const collectionName of requiredCollections) {
        if (!collectionNames.has(collectionName)) {
          await db.createCollection(collectionName);
          console.log(`${collectionName} collection created!`);
        } else {
          console.log(`${collectionName} collection already exists!`);
        }
      }

      // ==========================================
      // DEFAULT CATEGORIES SEEDING
      // ==========================================

      const defaultCategories = [
        {
          name: "Electronics",
          slug: "electronics",
          description: "Electronic devices and gadgets.",
          isActive: true,
        },
        {
          name: "Mobile & Accessories",
          slug: "mobile-accessories",
          description: "Mobile phones and accessories.",
          isActive: true,
        },
        {
          name: "Computers & Laptops",
          slug: "computers-laptops",
          description: "Computers, laptops and accessories.",
          isActive: true,
        },
        {
          name: "Fashion & Clothing",
          slug: "fashion-clothing",
          description: "Clothing, shoes and fashion items.",
          isActive: true,
        },
        {
          name: "Home & Furniture",
          slug: "home-furniture",
          description: "Home appliances and furniture.",
          isActive: true,
        },
        {
          name: "Vehicles",
          slug: "vehicles",
          description: "Vehicles and vehicle accessories.",
          isActive: true,
        },
        {
          name: "Books & Education",
          slug: "books-education",
          description: "Books and educational materials.",
          isActive: true,
        },
        {
          name: "Sports & Fitness",
          slug: "sports-fitness",
          description: "Sports and fitness equipment.",
          isActive: true,
        },
      ];

      const categoriesCollection = db.collection("categories");

      for (const category of defaultCategories) {
        const existingCategory = await categoriesCollection.findOne({
          $or: [
            { slug: category.slug },
            { name: category.name },
          ],
        });

        if (!existingCategory) {
          await categoriesCollection.insertOne({
            ...category,
            createdAt: new Date(),
            updatedAt: new Date(),
          });

          console.log(`Category added: ${category.name}`);
        }
      }

      console.log("Default categories checked successfully!");

      // ==========================================
      // DATABASE INDEXES
      // ==========================================

      await db.collection("reviews").createIndex(
        { orderId: 1 },
        { unique: true, name: "unique_review_per_order" }
      );

      await db.collection("payments").createIndex(
        { transactionId: 1 },
        { unique: true, name: "unique_payment_transaction" }
      );

      await db.collection("wishlist").createIndex(
        { userId: 1, listingId: 1 },
        { unique: true, name: "unique_wishlist_item" }
      );

      console.log("Database indexes checked successfully!");

      return db;
    })().catch((error) => {
      connectionPromise = null;
      db = null;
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

app.use(
  cors({
    origin: CLIENT_URL,
    credentials: true,
  })
);

// ==========================================
// STRIPE WEBHOOK RAW BODY
// MUST BE BEFORE express.json()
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
  res.status(200).send("BazarLoop API is running!");
});

app.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "BazarLoop Server is healthy.",
  });
});

// ==========================================
// API ROUTES
// ==========================================

app.use("/api/listings", equipmentRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/wishlist", favoriteRoutes);
app.use("/api/users", userRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/orders", rentalRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/reviews", reviewRoutes);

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
        console.log(`BazarLoop server running on port ${PORT}.`);
      });
    } catch (error) {
      console.error("Server startup failed:", error);

      await client.close().catch(() => undefined);

      process.exit(1);
    }
  }

  startServer();
}
