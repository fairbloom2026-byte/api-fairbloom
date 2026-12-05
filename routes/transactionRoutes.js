const express = require("express");
const rateLimit = require("express-rate-limit");
const router = express.Router();

const {
  getTransactions,
  getMyTransactions,
  getPendingTransactions,
  uploadProof,
  reviewTransaction,
} = require("../controllers/transactionController");
const { protect, authorize } = require("../middleware/auth");
const requireApproved = require("../middleware/requireApproved");
const { uploadImage } = require("../middleware/upload");

// Per-user cap on proof uploads, so nobody can fill the database.
const proofLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => String(req.user._id),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "You're uploading too quickly. Please wait a few minutes." },
});

// There is no POST here anymore: transactions are created only by accepted deals.

router.get("/mine", protect, authorize("farmer", "buyer"), getMyTransactions);
router.get("/pending", protect, authorize("admin"), getPendingTransactions);
router.get("/", protect, authorize("admin"), getTransactions);

router.post(
  "/:id/proof",
  protect,
  authorize("farmer", "buyer"),
  requireApproved,
  proofLimiter,
  uploadImage("image"),
  uploadProof
);
router.patch("/:id/review", protect, authorize("admin"), reviewTransaction);

module.exports = router;
