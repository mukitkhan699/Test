const { createPool } = require("../config/database");

const pool = createPool();

module.exports = pool;
