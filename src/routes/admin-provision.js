const express = require("express");
const pool = require("../database/pool");
const provisionService = require("../services/admin-provision-service");
const { requireExpectedOrigin } = require("../middleware/origin");

const router = express.Router();

router.use(requireExpectedOrigin);

// POST /api/v1/admin/provision — initial administrator provisioning (one-time)
router.post("/", async (req, res, next) => {
  try {
    if (!provisionService.isProvisioningEnabled()) {
      return res.status(403).json({ error: "Provisioning not available" });
    }

    const { provisionToken, email, displayName, password } = req.body || {};

    let result;
    try {
      result = await provisionService.provisionAdministrator(pool, {
        provisionToken,
        email,
        displayName,
        password,
      });
    } catch (error) {
      if (error instanceof provisionService.ProvisionError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    return res.status(201).json({
      status: "provisioned",
      user: {
        id: result.id,
        email: result.email,
        displayName: result.displayName,
        accountStatus: result.accountStatus,
        roles: result.roles,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/admin/provision/status — check provisioning status
router.get("/status", async (req, res, next) => {
  try {
    const enabled = provisionService.isProvisioningEnabled();
    const adminExists = await provisionService.isAdministratorExists(pool);

    return res.status(200).json({
      provisioningEnabled: enabled,
      administratorExists: adminExists,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;