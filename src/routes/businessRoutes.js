const router = require("express").Router();
const authMiddleware = require("../middlewares/authMiddleware");
const businessMiddleware = require("../middlewares/business.middleware");
const businessController = require("../controllers/businessController");

const alignBusinessIdParam = (req, res, next) => {
  const headerBizId =
    req.headers["x-business-id"] ||
    req.headers["business-id"] ||
    req.headers["x-businessid"];
  if (headerBizId && String(headerBizId).trim().replace(/^["']|["']$/g, "") !== req.params.id) {
    return res.status(400).json({
      success: false,
      message: "Business ID in URL does not match x-business-id header",
    });
  }
  req.params.businessId = req.params.id;
  next();
};

router.post("/create", authMiddleware, businessController.createBusiness);
router.get("/", authMiddleware, businessController.getMyData);
router.get("/:id", authMiddleware, businessController.getBusinessById);
router.get("/:id/subscription", authMiddleware, businessController.getBusinessSubscription);
router.get("/:businessId/users", authMiddleware, businessController.getBusinessUsersList);
router.get(
  "/:id/assistant-context",
  authMiddleware,
  alignBusinessIdParam,
  businessMiddleware,
  businessController.getAssistantContext
);

module.exports = router;
