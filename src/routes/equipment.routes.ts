
import { Router, type Request, type Response } from "express";
import { ObjectId, type Filter } from "mongodb";

import { getDB } from "../server.js";
import { verifyToken, verifySeller } from "../middleware/auth.middleware.js";

const router = Router();

// ==========================================
// TYPES
// ==========================================

const LISTING_CONDITIONS = [
  "new",
  "like-new",
  "used",
  "refurbished",
] as const;

type ListingCondition = (typeof LISTING_CONDITIONS)[number];

type ListingStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "sold"
  | "active";

type SortOption =
  | "newest"
  | "oldest"
  | "price-asc"
  | "price-desc"
  | "popular";

interface Listing {
  _id?: ObjectId;
  title: string;
  description: string;
  images: string[];
  price: number;
  categoryId: ObjectId;
  condition: ListingCondition;
  location: string;
  sellerId: ObjectId;
  status: ListingStatus;
  isFeatured: boolean;
  views: number;
  createdAt: Date;
  updatedAt: Date;
}

interface SellerUser {
  _id: ObjectId;
  email: string;
  role: string;
  sellerStatus?: string;
  isBanned?: boolean;
}

const SORT_OPTIONS: readonly SortOption[] = [
  "newest",
  "oldest",
  "price-asc",
  "price-desc",
  "popular",
];

// ==========================================
// HELPERS
// ==========================================

function isValidObjectId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id);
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

function isListingCondition(
  value: unknown
): value is ListingCondition {
  return (
    typeof value === "string" &&
    LISTING_CONDITIONS.includes(value as ListingCondition)
  );
}

function isSortOption(value: unknown): value is SortOption {
  return (
    typeof value === "string" &&
    SORT_OPTIONS.includes(value as SortOption)
  );
}

function getQueryString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

async function getApprovedSeller(
  email: string
): Promise<SellerUser | null> {
  const db = getDB();

  const seller = await db.collection<SellerUser>("user").findOne({
    email: email.toLowerCase(),
    role: "seller",
    sellerStatus: "approved",
    isBanned: { $ne: true },
  });

  return seller;
}

// ==========================================
// GET ALL PUBLIC LISTINGS
// SEARCH, FILTER, SORT AND PAGINATION
// ==========================================

router.get("/", async (req: Request, res: Response) => {
  try {
    const db = getDB();

    const search = getQueryString(req.query.search);
    const categoryId = getQueryString(req.query.categoryId);
    const location = getQueryString(req.query.location);
    const condition = getQueryString(req.query.condition);

    const minPriceValue = getQueryString(req.query.minPrice);
    const maxPriceValue = getQueryString(req.query.maxPrice);

    const minPrice =
      minPriceValue !== "" ? Number(minPriceValue) : undefined;

    const maxPrice =
      maxPriceValue !== "" ? Number(maxPriceValue) : undefined;

    const pageValue = getQueryString(req.query.page);
    const limitValue = getQueryString(req.query.limit);

    const page = pageValue ? Number(pageValue) : 1;
    const limit = limitValue ? Number(limitValue) : 10;

    const requestedSort = getQueryString(req.query.sort);

    const sort: SortOption = isSortOption(requestedSort)
      ? requestedSort
      : "newest";

    if (!Number.isInteger(page) || page < 1) {
      return sendError(res, 400, "Invalid page number.");
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return sendError(
        res,
        400,
        "Limit must be between 1 and 50."
      );
    }

    if (
      minPrice !== undefined &&
      (!Number.isFinite(minPrice) || minPrice < 0)
    ) {
      return sendError(res, 400, "Invalid minimum price.");
    }

    if (
      maxPrice !== undefined &&
      (!Number.isFinite(maxPrice) || maxPrice < 0)
    ) {
      return sendError(res, 400, "Invalid maximum price.");
    }

    if (
      minPrice !== undefined &&
      maxPrice !== undefined &&
      minPrice > maxPrice
    ) {
      return sendError(
        res,
        400,
        "Minimum price cannot exceed maximum price."
      );
    }

    if (categoryId && !isValidObjectId(categoryId)) {
      return sendError(res, 400, "Invalid category ID.");
    }

    if (condition && !isListingCondition(condition)) {
      return sendError(res, 400, "Invalid listing condition.");
    }

    const filter: Filter<Listing> = {
      status: { $in: ["approved", "active"] },
    };

    if (search) {
      const searchRegex = new RegExp(escapeRegex(search), "i");

      filter.$or = [
        { title: searchRegex },
        { description: searchRegex },
      ];
    }

    if (categoryId) {
      filter.categoryId = new ObjectId(categoryId);
    }

    if (location) {
      filter.location = new RegExp(escapeRegex(location), "i");
    }

   if (condition && isListingCondition(condition)) {
  filter.condition = condition;
}

    if (minPrice !== undefined || maxPrice !== undefined) {
      filter.price = {
        ...(minPrice !== undefined ? { $gte: minPrice } : {}),
        ...(maxPrice !== undefined ? { $lte: maxPrice } : {}),
      };
    }

    const sortOptions = {
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      "price-asc": { price: 1 },
      "price-desc": { price: -1 },
      popular: { views: -1 },
    } as const;

    const totalListings = await db
      .collection<Listing>("listings")
      .countDocuments(filter);

    const listings = await db
      .collection<Listing>("listings")
      .find(filter)
      .sort(sortOptions[sort])
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();

    return res.status(200).json({
      success: true,
      message: "Listings fetched successfully.",
      data: listings,
      pagination: {
        totalListings,
        currentPage: page,
        totalPages: Math.ceil(totalListings / limit),
        limit,
      },
    });
  } catch (error) {
    console.error("Get listings error:", error);

    return sendError(res, 500, "Failed to fetch listings.");
  }
});

// ==========================================
// GET FEATURED LISTINGS
// MAXIMUM 6 APPROVED ITEMS
// ==========================================

router.get("/featured", async (_req: Request, res: Response) => {
  try {
    const db = getDB();

    const listings = await db
      .collection<Listing>("listings")
      .find({
        status: { $in: ["approved", "active"] },
        isFeatured: true,
      })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray();

    return res.status(200).json({
      success: true,
      message: "Featured listings fetched successfully.",
      data: listings,
    });
  } catch (error) {
    console.error("Get featured listings error:", error);

    return sendError(
      res,
      500,
      "Failed to fetch featured listings."
    );
  }
});

// ==========================================
// GET SELLER'S OWN LISTINGS
// SELLER ONLY
// ==========================================

router.get(
  "/my",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const seller = await getApprovedSeller(email);

      if (!seller) {
        return sendError(
          res,
          403,
          "Only approved sellers can access their listings."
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

      const db = getDB();

      const listings = await db
        .collection<Listing>("listings")
        .find({ sellerId })
        .sort({ createdAt: -1 })
        .toArray();

      return res.status(200).json({
        success: true,
        message: "Your listings fetched successfully.",
        data: listings,
      });
    } catch (error) {
      console.error("Get seller listings error:", error);

      return sendError(
        res,
        500,
        "Failed to fetch your listings."
      );
    }
  }
);

// ==========================================
// GET SINGLE PUBLIC LISTING
// INCREASE VIEW COUNT
// ==========================================

router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return sendError(res, 400, "Invalid listing ID.");
    }

    const db = getDB();
    const listingId = new ObjectId(id);

    const listing = await db
      .collection<Listing>("listings")
      .findOneAndUpdate(
        {
          _id: listingId,
          status: { $in: ["approved", "active"] },
        },
        {
          $inc: { views: 1 },
        },
        {
          returnDocument: "after",
        }
      );

    if (!listing) {
      return sendError(res, 404, "Listing not found.");
    }

    return res.status(200).json({
      success: true,
      message: "Listing fetched successfully.",
      data: listing,
    });
  } catch (error) {
    console.error("Get single listing error:", error);

    return sendError(res, 500, "Failed to fetch listing.");
  }
});

// ==========================================
// ADD NEW LISTING
// APPROVED SELLER ONLY
// ==========================================

router.post(
  "/",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const seller = await getApprovedSeller(email);

      if (!seller) {
        return sendError(
          res,
          403,
          "Your seller account must be approved before creating listings."
        );
      }

      const sellerId = toObjectId(seller._id);

      if (!sellerId) {
        console.error("Invalid seller account ID:", {
          sellerEmail: seller.email,
          sellerId: seller._id,
        });

        return sendError(
          res,
          500,
          "Seller account information is invalid."
        );
      }

      console.log("NEW LISTING SELLER DEBUG:", {
        sellerId: sellerId.toHexString(),
        sellerEmail: seller.email,
        isObjectId: sellerId instanceof ObjectId,
      });

      const body = req.body as Record<string, unknown>;

      const {
        title,
        description,
        images,
        price,
        categoryId,
        condition,
        location,
      } = body;

      if (
        typeof title !== "string" ||
        title.trim().length < 3 ||
        title.trim().length > 150
      ) {
        return sendError(
          res,
          400,
          "Title must be between 3 and 150 characters."
        );
      }

      if (
        typeof description !== "string" ||
        description.trim().length < 10 ||
        description.trim().length > 5000
      ) {
        return sendError(
          res,
          400,
          "Description must be between 10 and 5000 characters."
        );
      }

      if (
        !Array.isArray(images) ||
        images.length === 0 ||
        images.length > 10 ||
        !images.every(
          (image: unknown) =>
            typeof image === "string" &&
            image.trim().length > 0 &&
            image.trim().length <= 2048
        )
      ) {
        return sendError(
          res,
          400,
          "Provide between 1 and 10 valid listing images."
        );
      }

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

      if (!isValidObjectId(categoryId)) {
        return sendError(res, 400, "Invalid category ID.");
      }

      if (!isListingCondition(condition)) {
        return sendError(res, 400, "Invalid listing condition.");
      }

      if (
        typeof location !== "string" ||
        location.trim().length < 2 ||
        location.trim().length > 200
      ) {
        return sendError(
          res,
          400,
          "Location must be between 2 and 200 characters."
        );
      }

      const db = getDB();

      const category = await db.collection("categories").findOne({
        _id: new ObjectId(categoryId),
        isActive: true,
      });

      if (!category) {
        return sendError(
          res,
          400,
          "Selected category does not exist or is inactive."
        );
      }

      const newListing: Listing = {
        title: title.trim(),
        description: description.trim(),
        images: images.map((image: string) => image.trim()),
        price,
        categoryId: new ObjectId(categoryId),
        condition,
        location: location.trim(),
        sellerId,
        status: "pending",
        isFeatured: false,
        views: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = await db
        .collection<Listing>("listings")
        .insertOne(newListing);

      return res.status(201).json({
        success: true,
        message: "Listing submitted for admin approval.",
        data: {
          _id: result.insertedId,
          ...newListing,
        },
      });
    } catch (error) {
      console.error("Add listing error:", error);

      return sendError(res, 500, "Failed to create listing.");
    }
  }
);

// ==========================================
// UPDATE OWN LISTING
// SELLER ONLY
// UPDATED LISTING RETURNS TO PENDING
// ==========================================

router.patch(
  "/:id",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidObjectId(id)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const seller = await getApprovedSeller(email);

      if (!seller) {
        return sendError(
          res,
          403,
          "Only approved sellers can update listings."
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

      const body = req.body as Record<string, unknown>;

      const updateData: Record<string, unknown> = {};

      const stringFields = [
        "title",
        "description",
        "location",
      ] as const;

      for (const field of stringFields) {
        const value = body[field];

        if (value === undefined) continue;

        if (
          typeof value !== "string" ||
          !value.trim()
        ) {
          return sendError(
            res,
            400,
            `${field} must be a non-empty string.`
          );
        }

        if (field === "title" && value.trim().length > 150) {
          return sendError(res, 400, "Title is too long.");
        }

        if (
          field === "description" &&
          value.trim().length > 5000
        ) {
          return sendError(res, 400, "Description is too long.");
        }

        if (
          field === "location" &&
          value.trim().length > 200
        ) {
          return sendError(res, 400, "Location is too long.");
        }

        updateData[field] = value.trim();
      }

      if (body.images !== undefined) {
        if (
          !Array.isArray(body.images) ||
          body.images.length === 0 ||
          body.images.length > 10 ||
          !body.images.every(
            (image: unknown) =>
              typeof image === "string" &&
              image.trim().length > 0 &&
              image.trim().length <= 2048
          )
        ) {
          return sendError(
            res,
            400,
            "Provide between 1 and 10 valid listing images."
          );
        }

        updateData.images = body.images.map(
          (image: string) => image.trim()
        );
      }

      if (body.price !== undefined) {
        if (
          typeof body.price !== "number" ||
          !Number.isFinite(body.price) ||
          body.price <= 0
        ) {
          return sendError(
            res,
            400,
            "Price must be a positive number."
          );
        }

        updateData.price = body.price;
      }

      if (body.categoryId !== undefined) {
        if (!isValidObjectId(body.categoryId)) {
          return sendError(res, 400, "Invalid category ID.");
        }

        const category = await getDB()
          .collection("categories")
          .findOne({
            _id: new ObjectId(body.categoryId),
            isActive: true,
          });

        if (!category) {
          return sendError(
            res,
            400,
            "Selected category does not exist or is inactive."
          );
        }

        updateData.categoryId = new ObjectId(body.categoryId);
      }

      if (body.condition !== undefined) {
        if (!isListingCondition(body.condition)) {
          return sendError(res, 400, "Invalid listing condition.");
        }

        updateData.condition = body.condition;
      }

      if (Object.keys(updateData).length === 0) {
        return sendError(
          res,
          400,
          "No valid listing information provided."
        );
      }

      updateData.status = "pending";
      updateData.isFeatured = false;
      updateData.updatedAt = new Date();

      const db = getDB();
      const listingId = new ObjectId(id);

      const result = await db
        .collection<Listing>("listings")
        .updateOne(
          {
            _id: listingId,
            sellerId,
            status: { $ne: "sold" },
          },
          {
            $set: updateData,
          }
        );

      if (result.matchedCount === 0) {
        return sendError(
          res,
          404,
          "Listing not found, already sold, or you do not own it."
        );
      }

      const updatedListing = await db
        .collection<Listing>("listings")
        .findOne({ _id: listingId });

      return res.status(200).json({
        success: true,
        message: "Listing updated and submitted for approval.",
        data: updatedListing,
      });
    } catch (error) {
      console.error("Update listing error:", error);

      return sendError(res, 500, "Failed to update listing.");
    }
  }
);

// ==========================================
// DELETE OWN LISTING
// SELLER ONLY
// ==========================================

router.delete(
  "/:id",
  verifyToken,
  verifySeller,
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      if (!isValidObjectId(id)) {
        return sendError(res, 400, "Invalid listing ID.");
      }

      const email = req.user?.email?.toLowerCase();

      if (!email) {
        return sendError(res, 401, "Authentication required.");
      }

      const seller = await getApprovedSeller(email);

      if (!seller) {
        return sendError(
          res,
          403,
          "Only approved sellers can delete listings."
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

      const db = getDB();

      const result = await db
        .collection<Listing>("listings")
        .deleteOne({
          _id: new ObjectId(id),
          sellerId,
        });

      if (result.deletedCount === 0) {
        return sendError(
          res,
          404,
          "Listing not found or you do not own it."
        );
      }

      return res.status(200).json({
        success: true,
        message: "Listing deleted successfully.",
      });
    } catch (error) {
      console.error("Delete listing error:", error);

      return sendError(res, 500, "Failed to delete listing.");
    }
  }
);

export default router;
