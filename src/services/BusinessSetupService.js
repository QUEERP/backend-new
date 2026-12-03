const prisma = require("../config/prisma");
const { getCountryData } = require("../utils/countryHelper");
const { provisionTaxRules } = require('./taxProvisioning.service');
const { sendBusinessTrialActivatedEmail } = require("../utils/mailer");
const { syncUserTrialStatus } = require("./trialSyncService");

class BusinessSetupService {
  async setupNewBusiness(name, country, businessType, userId, clientOrigin = null, planName = null) {
    const countryInfo = getCountryData(country); // country is now CCA2 code like 'IN', 'AE'

    // Fallback if country info not found
    const countryCode = countryInfo ? countryInfo.code : 'IN';
    const currencyCode = countryInfo ? countryInfo.currencyCode : 'INR';
    const currencySymbol = countryInfo ? countryInfo.currencySymbol : '₹';
    const taxType = countryInfo ? countryInfo.taxType : 'INDIA_GST';

    const isIndia = countryCode === 'IN';
    const isUAE = countryCode === 'AE';
    const invoicePrefix = isIndia ? 'INV-IND-' : (isUAE ? 'INV-UAE-' : 'INV-');

    // Default Finance Accounts based on Country
    const defaultAccounts = isIndia ? [
      { name: "CGST Payable", type: "LIABILITY", code: "L-101" },
      { name: "SGST Payable", type: "LIABILITY", code: "L-102" },
      { name: "IGST Payable", type: "LIABILITY", code: "L-103" },
      { name: "Sales Revenue", type: "INCOME", code: "I-201" },
      { name: "Cost of Goods Sold", type: "EXPENSE", code: "E-301" }
    ] : (isUAE ? [
      { name: "VAT Payable", type: "LIABILITY", code: "L-101" },
      { name: "VAT Receivable", type: "ASSET", code: "A-102" },
      { name: "Sales Revenue", type: "INCOME", code: "I-201" },
      { name: "Cost of Goods Sold", type: "EXPENSE", code: "E-301" }
    ] : []);

    // Resolve new relational fields: countryId, baseCurrencyId, taxFrameworkId
    const countryRecord = await prisma.country.upsert({
      where: { code: countryCode },
      update: {},
      create: { code: countryCode, name: countryInfo?.name || countryCode }
    });
    const currencyRecord = await prisma.currency.upsert({
      where: { code: currencyCode },
      update: {},
      create: { code: currencyCode, name: currencyCode, symbol: currencySymbol || currencyCode, decimalPrecision: 2 }
    });
    // TaxFramework is optional — only link if seeded for this country.
    // TaxFramework.countryId is a plain scalar String (no relation object),
    // so we resolve via countryRecord.id (already upserted above).
    const taxFrameworkRecord = await prisma.taxFramework.findFirst({
      where: { countryId: countryRecord.id }
    });

    const business = await prisma.$transaction(async (tx) => {
      // Fetch owner to inherit trial start & expiry from user registration
      const owner = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          name: true,
          email: true,
          createdAt: true,
          isTrial: true,
          trialStartsAt: true,
          trialExpiresAt: true,
        },
      });

      const isTrial = Boolean(owner?.isTrial);
      const trialStartDate = owner?.trialStartsAt || owner?.createdAt || new Date();
      const trialExpiresAt = owner?.trialExpiresAt || new Date(trialStartDate.getTime() + 7 * 24 * 60 * 60 * 1000);
      const isExpired = isTrial && new Date() > trialExpiresAt;
      const trialDaysCount = Math.max(1, Math.round((trialExpiresAt.getTime() - trialStartDate.getTime()) / (24 * 60 * 60 * 1000)));

      let resolvedPlanName = planName;
      if (!resolvedPlanName) {
        if (isTrial) {
          if (trialDaysCount <= 7) {
            resolvedPlanName = "Growth (7-Day Free Trial)";
          } else if (trialDaysCount >= 85) {
            resolvedPlanName = "Free (90-Day Free Trial)";
          } else {
            resolvedPlanName = `${trialDaysCount}-Day Free Trial`;
          }
        } else {
          resolvedPlanName = "Growth ($7)";
        }
      }

      // 1. Create Business
      const newBusiness = await tx.business.create({
        data: {
          name,
          countryCode: countryCode,
          currencyCode: currencyCode,
          currencySymbol: currencySymbol,
          taxType: taxType,
          currency: currencyCode, // Keeping old field populated to prevent immediate breakages
          businessType: businessType || "Trading",
          ownerId: userId,
          isActive: isTrial ? !isExpired : true, // If trial expired, business is inactive immediately
          countryId: countryRecord.id,
          baseCurrencyId: currencyRecord.id,
          taxFrameworkId: taxFrameworkRecord?.id || null,
        }
      });

      // 2. Create Subscription (Linked to user's Free Trial / Growth Plan)
      await tx.subscription.create({
        data: {
          businessId: newBusiness.id,
          status: isTrial && isExpired ? "EXPIRED" : "ACTIVE",
          startDate: isTrial ? trialStartDate : new Date(),
          expiresAt: isTrial ? trialExpiresAt : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          planName: resolvedPlanName,
          notes: isTrial
            ? (isExpired
                ? `${resolvedPlanName} period has expired.`
                : `${resolvedPlanName} linked to account registration date. (Up to 5 users included)`)
            : `${resolvedPlanName} subscription. (Up to 5 users included)`,
        }
      });

      // 3. Create Settings
      await tx.settings.create({
        data: {
          businessId: newBusiness.id,
          companyName: name,
          currency: currencyCode,
          currencySymbol,
          invoicePrefix,
          invoiceFormat: "INV-YYYY-MM-DD-COUNT",
          defaultWarehouseId: null, // Will update below
          invoiceTemplate: isIndia ? "india_gst_modern" : "uae_vat_modern"
        }
      });

      // 4. Roles & Permissions
      const adminRole = await tx.role.create({ data: { name: "Admin", businessId: newBusiness.id } });
      await tx.role.create({ data: { name: "Manager", businessId: newBusiness.id } });
      await tx.role.create({ data: { name: "Accountant", businessId: newBusiness.id } });
      await tx.role.create({ data: { name: "User", businessId: newBusiness.id } });
      await tx.role.create({ data: { name: "Viewer", businessId: newBusiness.id } });

      const permissions = await tx.permission.findMany();
      if (permissions.length > 0) {
        await tx.rolePermission.createMany({
          data: permissions.map(p => ({ roleId: adminRole.id, permissionId: p.id }))
        });
      }

      await tx.businessUser.create({
        data: { userId, businessId: newBusiness.id, roleId: adminRole.id }
      });

      // 5. Default Warehouse (Removed as requested by user to stop auto-creation)

      // 6. Default Accounts
      if (defaultAccounts.length > 0) {
        await tx.account.createMany({
          data: defaultAccounts.map(a => ({ ...a, businessId: newBusiness.id }))
        });
      }

      // Update User Active Business
      await tx.user.update({
        where: { id: userId },
        data: { activeBusinessId: newBusiness.id }
      });

      return newBusiness;
    }, { timeout: 20000 });

    // 7. Initialize Compliance Rules (outside transaction to avoid deadlocks with existing engine)
    const complianceEngine = require('./compliance/ComplianceEngine');
    // Note: in a real implementation, we would register country-specific rules here

    // Setup Country Specific Tax Configuration
    await this.setupCountryCompliance(business.id, countryCode);

    // Send 90-Day Free Trial activation email to the business owner
    try {
      const owner = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          name: true,
          email: true,
          isTrial: true,
          trialStartsAt: true,
          trialExpiresAt: true,
          createdAt: true,
        },
      });
      if (owner && owner.email && owner.isTrial) {
        const trialExpiresAt = owner.trialExpiresAt || new Date((owner.trialStartsAt || owner.createdAt).getTime() + 90 * 24 * 60 * 60 * 1000);
        sendBusinessTrialActivatedEmail(owner.email, owner.name, business.name, trialExpiresAt, business.id, clientOrigin).catch((err) => {
          console.error("[BusinessSetup] Trial email caught error:", err.message);
        });
      }
    } catch (err) {
      console.error("[BusinessSetup] Failed to trigger trial activated email:", err.message);
    }

    // Sync trial status to ensure all user businesses are consistent
    await syncUserTrialStatus(userId);

    return business;
  }

  async setupCountryCompliance(businessId, countryCode) {
    const isIndia = countryCode === 'IN';
    const isUAE = countryCode === 'AE';

    // 1. Compliance rules (field validation reminders)
    const rulesToCreate = [];

    if (isIndia) {
      rulesToCreate.push({
        businessId,
        modelName: 'Business',
        fieldName: 'gstNumber',
        ruleType: 'REQUIRED',
        severity: 'HIGH',
        description: 'GST Number is required for Indian Business. Please configure it in Settings.'
      });
      rulesToCreate.push({
        businessId,
        modelName: 'Business',
        fieldName: 'financialYearStart',
        ruleType: 'REQUIRED',
        severity: 'HIGH',
        description: 'Financial Year Start is required. Please configure it in Settings.'
      });
    }

    if (isUAE) {
      rulesToCreate.push({
        businessId,
        modelName: 'Settings',
        fieldName: 'trn',
        ruleType: 'REQUIRED',
        severity: 'HIGH',
        description: 'TRN is required for UAE Business. Please configure it in Settings.'
      });
    }

    for (const ruleData of rulesToCreate) {
      const existingRule = await prisma.complianceRule.findFirst({
        where: { businessId, fieldName: ruleData.fieldName, modelName: ruleData.modelName }
      });
      if (!existingRule) {
        await prisma.complianceRule.create({
          data: { ...ruleData, isActive: true }
        });
      }
    }

    // 2. Auto-provision TaxRule rows for this business based on its country
    //    This makes the TaxEngine work immediately without manual configuration.
    //    Countries without a manifest are skipped with a warning (not an error).
    try {
      await provisionTaxRules(businessId, countryCode);
    } catch (err) {
      // Log but don't fail business creation — a missing framework is a data gap,
      // not a reason to block the business from being created.
      console.error(`[BusinessSetup] TaxProvisioning failed for ${countryCode}: ${err.message}`);
    }
  }
}

module.exports = new BusinessSetupService();
