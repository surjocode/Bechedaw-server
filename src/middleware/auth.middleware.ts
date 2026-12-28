
import type {
  Request,
  Response,
  NextFunction,
  RequestHandler,
} from "express";

import { createRemoteJWKSet, jwtVerify } from "jose";

// ==========================================
// TYPES
// ==========================================

export type UserRole = "user" | "seller" | "admin";

export interface AuthenticatedUser {
  email: string;
  role: UserRole;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthenticatedUser;
  }
}

// ==========================================
// JWKS CONFIGURATION
// ==========================================

let JWKS: ReturnType<typeof createRemoteJWKSet> | null = null;

function getAuthConfig() {
  const baseURL = process.env.BETTER_AUTH_URL;

  if (!baseURL) {
    throw new Error("BETTER_AUTH_URL is missing from backend .env");
  }

  if (!JWKS) {
    JWKS = createRemoteJWKSet(
      new URL(`${baseURL}/api/auth/jwks`)
    );
  }

  return { JWKS };
}

// ==========================================
// ROLE VALIDATION
// ==========================================

const isUserRole = (role: unknown): role is UserRole =>
  role === "user" || role === "seller" || role === "admin";

// ==========================================
// VERIFY JWT TOKEN
// ==========================================

export const verifyToken: RequestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authorization = req.headers.authorization;

    if (!authorization?.startsWith("Bearer ")) {
      res.status(401).json({
        success: false,
        message: "Unauthorized. Token is required.",
      });
      return;
    }

    const token = authorization.slice(7).trim();

    if (!token) {
      res.status(401).json({
        success: false,
        message: "Invalid authorization token.",
      });
      return;
    }

    const { JWKS } = getAuthConfig();
    const { payload } = await jwtVerify(token, JWKS);

    const email = payload.email;
    const role = payload.role;

    if (typeof email !== "string" || !email.trim()) {
      res.status(401).json({
        success: false,
        message: "Invalid token email.",
      });
      return;
    }

    if (!isUserRole(role)) {
      res.status(403).json({
        success: false,
        message: "Invalid user role.",
      });
      return;
    }

    req.user = {
      email: email.trim().toLowerCase(),
      role,
    };

    next();
  } catch (error) {
    console.error(
      "JWT verification failed:",
      error instanceof Error ? error.message : "Unknown error"
    );

    res.status(401).json({
      success: false,
      message: "Invalid or expired token.",
    });
  }
};

// ==========================================
// USER AUTHORIZATION
// ==========================================

export const verifyUser: RequestHandler = (
  req,
  res,
  next
) => {
  if (req.user?.role !== "user") {
    res.status(403).json({
      success: false,
      message: "Access denied. User permission required.",
    });
    return;
  }

  next();
};

// ==========================================
// SELLER AUTHORIZATION
// ==========================================

export const verifySeller: RequestHandler = (
  req,
  res,
  next
) => {
  if (req.user?.role !== "seller") {
    res.status(403).json({
      success: false,
      message: "Access denied. Seller permission required.",
    });
    return;
  }

  next();
};

// ==========================================
// ADMIN AUTHORIZATION
// ==========================================

export const verifyAdmin: RequestHandler = (
  req,
  res,
  next
) => {
  if (req.user?.role !== "admin") {
    res.status(403).json({
      success: false,
      message: "Access denied. Admin permission required.",
    });
    return;
  }

  next();
};

// ==========================================
// TEMPORARY BACKWARD COMPATIBILITY
// These aliases will be removed after route updates.
// ==========================================

export const verifyRenter = verifyUser;
export const verifyOwner = verifySeller;
