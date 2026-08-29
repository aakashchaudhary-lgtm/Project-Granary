/**
 * POST /api/auth  { store }  ->  { token, expiresIn, bins }
 *
 * Opens a census session for a store. There is no passcode — any caller with a
 * valid store code gets a token. The token exists to bind subsequent writes to
 * that one store, not to prove who the caller is.
 */

const { mintToken, TOKEN_TTL_SEC } = require('../lib/auth');
const { isStore, masterSize } = require('../lib/stores');
const { json, readBody, methodGuard, clean } = require('../lib/http');

module.exports = async (req, res) => {
  if (methodGuard(req, res, ['POST'])) return;

  const store = clean(readBody(req).store, 12).toUpperCase();
  if (!isStore(store)) return json(res, 400, { error: 'Unknown store code.' });

  return json(res, 200, {
    token: mintToken(store),
    expiresIn: TOKEN_TTL_SEC,
    bins: masterSize(store),
  });
};
