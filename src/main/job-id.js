const { randomUUID } = require('node:crypto');

function createJobId() {
  return randomUUID().replace(/-/g, '').slice(0, 8);
}

module.exports = { createJobId };
