const express = require("express");
const router = express.Router();

const {
  listUsers,
  getUser,
  setUserStatus,
  downloadBackup,
  eraseUserByAdmin,
  listVerifications,
  reviewVerification,
  setFarmArea,
} = require("../controllers/adminController");
const {
  userStatusValidation,
  adminEraseValidation,
  verificationDecisionValidation,
  farmAreaValidation,
} = require("../middleware/validators");
const { protect, authorize } = require("../middleware/auth");

// Every route in this file is admin-only.
router.use(protect, authorize("admin"));

router.get("/users", listUsers);
router.get("/users/:id", getUser);
router.patch("/users/:id/status", userStatusValidation, setUserStatus);
router.post("/users/:id/erase", adminEraseValidation, eraseUserByAdmin);

router.get("/verifications", listVerifications);
router.patch("/users/:id/verification", verificationDecisionValidation, reviewVerification);
router.patch("/users/:id/farm-area", farmAreaValidation, setFarmArea);

router.get("/backup", downloadBackup);

module.exports = router;
