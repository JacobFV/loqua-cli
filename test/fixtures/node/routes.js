// Fastify-style handler module; the type import is enough to enable request.t extraction.
/** @typedef {import("@generic-translation/node").GenericTranslationRequestExtensions} Ext */
const { msg } = require("@generic-translation/node");

const BYE = msg("Goodbye!");

module.exports = async function routes(app) {
  app.get("/bye", async (request) => ({ message: request.t(BYE), other: request.t("See you soon") }));
};
