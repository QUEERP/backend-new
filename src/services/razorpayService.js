const Razorpay = require("razorpay");
const crypto = require("crypto");

function cleanEnv(val) {
  if (!val) return "";
  let cleaned = String(val).trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

class RazorpayService {
  /**
   * Returns a Razorpay instance using environment keys.
   * Does NOT crash if keys are missing.
   */
  static getInstance() {
    const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID);
    const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);

    if (!keyId || !keySecret) {
      return null;
    }

    return new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
  }

  /**
   * Check if Razorpay API keys are configured
   */
  static isConfigured() {
    const keyId = cleanEnv(process.env.RAZORPAY_KEY_ID);
    const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
    return Boolean(keyId && keySecret);
  }

  /**
   * Get public Key ID for client-side checkout. Only public key goes to client.
   */
  static getKeyId() {
    return cleanEnv(process.env.RAZORPAY_KEY_ID);
  }

  /**
   * Detect current environment based on key prefix
   * @returns {"test" | "live"}
   */
  static getEnvironment() {
    const keyId = this.getKeyId();
    return keyId.startsWith("rzp_test_") ? "test" : "live";
  }

  /**
   * Create an order in Razorpay (Standard Payment Gateway for $7 USD monthly payment)
   * @param {Object} params
   * @param {number} params.amount - amount in minor units (integer cents, e.g. 700 for $7.00 USD)
   * @param {string} params.currency - e.g. "USD"
   * @param {string} [params.receipt]
   * @param {Object} [params.notes]
   */
  static async createOrder({ amount, currency = "USD", receipt, notes = {} }) {
    const instance = this.getInstance();
    if (!instance) {
      throw new Error("Razorpay credentials are not configured in environment.");
    }

    const options = {
      amount: Math.round(Number(amount)),
      currency: String(currency).toUpperCase(),
      receipt: receipt || `sub_${Date.now()}`.slice(0, 40),
      notes,
    };

    return await instance.orders.create(options);
  }

  /**
   * Verify HMAC-SHA256 signature returned by Razorpay Checkout for orders:
   * order_id|payment_id using RAZORPAY_KEY_SECRET with timing-safe comparison.
   *
   * @param {Object} params
   * @param {string} params.orderId - razorpay_order_id
   * @param {string} params.paymentId - razorpay_payment_id
   * @param {string} params.signature - razorpay_signature
   * @returns {boolean}
   */
  static verifySignature({ orderId, paymentId, signature }) {
    const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
    if (!keySecret) {
      throw new Error("RAZORPAY_KEY_SECRET is not configured in environment.");
    }

    if (!orderId || !paymentId || !signature) {
      return false;
    }

    const payload = `${orderId}|${paymentId}`;
    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(payload)
      .digest("hex");

    try {
      const expectedBuf = Buffer.from(expectedSignature, "utf8");
      const signatureBuf = Buffer.from(signature, "utf8");
      if (expectedBuf.length !== signatureBuf.length) {
        return false;
      }
      return crypto.timingSafeEqual(expectedBuf, signatureBuf);
    } catch {
      return false;
    }
  }

  /**
   * Create a recurring plan in Razorpay
   * @param {Object} params
   * @param {string} params.period - 'daily' | 'weekly' | 'monthly' | 'yearly'
   * @param {number} params.interval - e.g. 1
   * @param {Object} params.item
   * @param {string} params.item.name
   * @param {number} params.item.amount - amount in minor units (integer)
   * @param {string} params.item.currency - e.g. "USD"
   * @param {string} [params.item.description]
   */
  static async createPlan({ period = "monthly", interval = 1, item }) {
    const instance = this.getInstance();
    if (!instance) {
      throw new Error("Razorpay credentials are not configured in environment.");
    }

    return await instance.plans.create({
      period,
      interval,
      item: {
        name: item.name,
        amount: Math.round(Number(item.amount)),
        currency: String(item.currency).toUpperCase(),
        description: item.description || "",
      },
    });
  }

  /**
   * Create a recurring subscription in Razorpay
   * @param {Object} params
   * @param {string} params.planId - Razorpay plan_id
   * @param {number} params.totalCount - total number of billing cycles (e.g. 120 for 10 years monthly)
   * @param {number} [params.startAt] - unix timestamp (seconds) when subscription should start billing (after trial)
   * @param {number} [params.customerNotify=1] - whether Razorpay notifies customer (1 or 0)
   * @param {Object} [params.notes] - server-provided metadata notes
   */
  static async createSubscription({
    planId,
    totalCount = 120,
    startAt,
    customerNotify = 1,
    notes = {},
  }) {
    const instance = this.getInstance();
    if (!instance) {
      throw new Error("Razorpay credentials are not configured in environment.");
    }

    const payload = {
      plan_id: planId,
      total_count: totalCount,
      quantity: 1,
      customer_notify: customerNotify,
      notes,
    };

    if (startAt) {
      payload.start_at = Math.floor(startAt);
    }

    return await instance.subscriptions.create(payload);
  }

  /**
   * Fetch a subscription from Razorpay server-side
   * @param {string} subscriptionId
   */
  static async fetchSubscription(subscriptionId) {
    const instance = this.getInstance();
    if (!instance) {
      throw new Error("Razorpay credentials are not configured in environment.");
    }

    return await instance.subscriptions.fetch(subscriptionId);
  }

  /**
   * Cancel a subscription in Razorpay
   * @param {string} subscriptionId
   * @param {boolean} [cancelAtCycleEnd=true] - true to cancel at period end, false for immediate
   */
  static async cancelSubscription(subscriptionId, cancelAtCycleEnd = true) {
    const instance = this.getInstance();
    if (!instance) {
      throw new Error("Razorpay credentials are not configured in environment.");
    }

    return await instance.subscriptions.cancel(subscriptionId, cancelAtCycleEnd);
  }

  /**
   * Verify Checkout signature: HMAC-SHA256 of "razorpay_payment_id|razorpay_subscription_id"
   * using RAZORPAY_KEY_SECRET with timing-safe comparison.
   *
   * @param {Object} params
   * @param {string} params.paymentId - razorpay_payment_id
   * @param {string} params.subscriptionId - razorpay_subscription_id
   * @param {string} params.signature - razorpay_signature returned by Checkout
   * @returns {boolean}
   */
  static verifySubscriptionPaymentSignature({ paymentId, subscriptionId, signature }) {
    const keySecret = cleanEnv(process.env.RAZORPAY_KEY_SECRET);
    if (!keySecret) {
      throw new Error("RAZORPAY_KEY_SECRET is not configured in environment.");
    }

    if (!paymentId || !subscriptionId || !signature) {
      return false;
    }

    const payload = `${paymentId}|${subscriptionId}`;
    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(payload)
      .digest("hex");

    try {
      const expectedBuf = Buffer.from(expectedSignature, "utf8");
      const signatureBuf = Buffer.from(signature, "utf8");
      if (expectedBuf.length !== signatureBuf.length) {
        return false;
      }
      return crypto.timingSafeEqual(expectedBuf, signatureBuf);
    } catch {
      return false;
    }
  }

  /**
   * Verify Webhook raw body signature using RAZORPAY_WEBHOOK_SECRET with timing-safe comparison.
   *
   * @param {Object} params
   * @param {Buffer|string} params.rawBody - RAW unparsed HTTP body
   * @param {string} params.signature - X-Razorpay-Signature header
   * @returns {boolean}
   */
  static verifyWebhookSignature({ rawBody, signature }) {
    const webhookSecret = cleanEnv(process.env.RAZORPAY_WEBHOOK_SECRET);
    if (!webhookSecret) {
      return false;
    }

    if (!rawBody || !signature) {
      return false;
    }

    const bodyBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(bodyBuffer)
      .digest("hex");

    try {
      const expectedBuf = Buffer.from(expectedSignature, "utf8");
      const signatureBuf = Buffer.from(signature, "utf8");
      if (expectedBuf.length !== signatureBuf.length) {
        return false;
      }
      return crypto.timingSafeEqual(expectedBuf, signatureBuf);
    } catch {
      return false;
    }
  }
}

module.exports = RazorpayService;
