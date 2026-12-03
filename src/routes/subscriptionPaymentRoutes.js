const router = require("express").Router();
const authMiddleware = require("../middlewares/authMiddleware");
const controller = require("../controllers/subscriptionPaymentController");

// Public endpoint to get Razorpay public key ID & configuration status
router.get("/config", controller.getConfig);

// Public/tenant endpoint to get available subscription tiers for a business (respecting allocation rules)
router.get("/available-plans", controller.getAvailablePlans);

// Authenticated owner creates a Razorpay order for Growth / custom plan
router.post("/create-order", authMiddleware, controller.createSubscriptionOrder);

// Authenticated owner verifies payment signature after completing Razorpay modal
router.post("/verify-payment", authMiddleware, controller.verifySubscriptionPayment);

// Authenticated owner activates 7-Day Free Trial on Growth Plan (no payment upfront, 5 users)
router.post("/activate-growth-trial", authMiddleware, controller.activateGrowthTrial);

// Authenticated owner activates 90-Day Free Trial (no payment needed, 3 users)
router.post("/activate-free", authMiddleware, controller.activateFreeTrial);

module.exports = router;
