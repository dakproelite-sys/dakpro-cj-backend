'use strict';

/**
 * DAKPRO ÉLITE — SYNCHRONISATION COMMANDES, PRIX GROS/DÉTAIL, ADRESSE, PAIEMENT & SUIVI CJ
 * Vercel Serverless Function
 * Fichier : api/cj-orders.js
 */

const BASE_URL = (
  process.env.CJ_BASE_URL ||
  'https://developers.cjdropshipping.com/api2.0/v1'
).replace(/\/+$/, '');

const FIREBASE_DB_URL = (
  process.env.FIREBASE_DATABASE_URL ||
  'https://dakpro-elite-default-rtdb.firebaseio.com'
).replace(/\/+$/, '');

const TOKEN_URL = `${BASE_URL}/authentication/getAccessToken`;
const REFRESH_URL = `${BASE_URL}/authentication/refreshAccessToken`;

let tokenCache = null;
let tokenPromise = null;

function setCorsHeaders(req, res) {
  const requestOrigin = req.headers.origin;
  if (requestOrigin && (requestOrigin.endsWith('dakproelite.com') || requestOrigin.includes('localhost'))) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.end(JSON.stringify(data));
}

async function readResponse(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { message: 'Réponse JSON invalide de CJ.' };
  }
}

function isSuccessful(response, data) {
  return (
    response.ok &&
    (data.code === undefined || data.code === 200 || data.code === 0) &&
    data.success !== false &&
    data.result !== false
  );
}

function getApiKey() {
  const apiKey = process.env.CJ_API_KEY;
  if (!apiKey) {
    throw new Error('CJ_API_KEY est absente des variables Vercel.');
  }
  return apiKey.trim();
}

async function obtainToken() {
  const apiKey = getApiKey();
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ apiKey })
  });
  const data = await readResponse(response);
  if (!isSuccessful(response, data) || !data.data || !data.data.accessToken) {
    const error = new Error(data.message || 'CJ refuse la récupération du token.');
    error.status = response.ok ? 502 : response.status;
    throw error;
  }
  tokenCache = {
    accessToken: data.data.accessToken,
    refreshToken: data.data.refreshToken,
    accessExpiry: Date.parse(data.data.accessTokenExpiryDate),
    refreshExpiry: Date.parse(data.data.refreshTokenExpiryDate)
  };
  return tokenCache.accessToken;
}

async function refreshToken() {
  if (
    !tokenCache ||
    !tokenCache.refreshToken ||
    (Number.isFinite(tokenCache.refreshExpiry) && Date.now() >= tokenCache.refreshExpiry)
  ) {
    return obtainToken();
  }
  const response = await fetch(REFRESH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ refreshToken: tokenCache.refreshToken })
  });
  const data = await readResponse(response);
  if (!isSuccessful(response, data) || !data.data || !data.data.accessToken) {
    if (data.code === 1600003) return obtainToken();
    const error = new Error(data.message || 'Impossible de renouveler le token CJ.');
    error.status = response.ok ? 502 : response.status;
    throw error;
  }
  tokenCache = {
    accessToken: data.data.accessToken,
    refreshToken: data.data.refreshToken || tokenCache.refreshToken,
    accessExpiry: Date.parse(data.data.accessTokenExpiryDate),
    refreshExpiry: Date.parse(data.data.refreshTokenExpiryDate)
  };
  return tokenCache.accessToken;
}

async function getToken(forceRefresh = false) {
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    if (forceRefresh) return refreshToken();
    if (
      tokenCache &&
      tokenCache.accessToken &&
      (!Number.isFinite(tokenCache.accessExpiry) || Date.now() < tokenCache.accessExpiry - 600000)
    ) {
      return tokenCache.accessToken;
    }
    if (tokenCache && tokenCache.refreshToken) return refreshToken();
    return obtainToken();
  })();
  try {
    return await tokenPromise;
  } finally {
    tokenPromise = null;
  }
}

async function callCJGet(path, params = {}) {
  const url = new URL(`${BASE_URL}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  let accessToken = await getToken();
  let response = await fetch(url.toString(), {
    method: 'GET',
    headers: { 'CJ-Access-Token': accessToken, 'Accept': 'application/json' }
  });
  let data = await readResponse(response);
  if (data.code === 1600001) {
    accessToken = await getToken(true);
    response = await fetch(url.toString(), {
      method: 'GET',
      headers: { 'CJ-Access-Token': accessToken, 'Accept': 'application/json' }
    });
    data = await readResponse(response);
  }
  if (!isSuccessful(response, data)) {
    throw new Error(data.message || 'Erreur CJ GET');
  }
  return data.data;
}

async function callCJPost(path, body = {}) {
  let accessToken = await getToken();
  let response = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'CJ-Access-Token': accessToken,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(body)
  });
  let data = await readResponse(response);
  if (data.code === 1600001) {
    accessToken = await getToken(true);
    response = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'CJ-Access-Token': accessToken,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(body)
    });
    data = await readResponse(response);
  }
  if (!isSuccessful(response, data)) {
    throw new Error(data.message || 'Erreur CJ POST');
  }
  return data.data;
}

async function fetchFirebaseData(path) {
  if (!FIREBASE_DB_URL) return null;
  try {
    const authSecret = process.env.FIREBASE_DB_SECRET ? `?auth=${process.env.FIREBASE_DB_SECRET}` : '';
    const url = `${FIREBASE_DB_URL}/${path.replace(/^\/+/, '')}.json${authSecret}`;
    const res = await fetch(url, { method: 'GET' });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn(`[Firebase Read Warning] ${path}:`, err.message);
    return null;
  }
}

async function saveOrderToFirebase(orderId, payload) {
  if (!FIREBASE_DB_URL) return;
  try {
    const authSecret = process.env.FIREBASE_DB_SECRET ? `?auth=${process.env.FIREBASE_DB_SECRET}` : '';
    const url = `${FIREBASE_DB_URL}/cj_orders/${encodeURIComponent(orderId)}.json${authSecret}`;
    await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        updatedAt: new Date().toISOString()
      })
    });
  } catch (err) {
    console.warn('[Firebase Order Save Warning]:', err.message);
  }
}

async function parseJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Format JSON invalide dans la requête.'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Calcule le prix unitaire en tenant compte du prix normal/réel CJ, de la variante (taille/couleur)
 * et des paliers de gros (par quantité ou remise en %).
 */
function resolveWholesaleUnitPrice(basePriceUsd, quantity, wholesaleTiers = []) {
  let effectivePrice = Number(basePriceUsd);
  let appliedTier = null;

  if (Array.isArray(wholesaleTiers)) {
    const eligible = wholesaleTiers
      .filter(t => quantity >= Number(t.minQty || 0))
      .sort((a, b) => Number(b.minQty || 0) - Number(a.minQty || 0));

    if (eligible.length > 0) {
      const top = eligible[0];
      if (top.unitPriceUsd !== undefined && Number(top.unitPriceUsd) > 0) {
        effectivePrice = Number(top.unitPriceUsd);
        appliedTier = top;
      } else if (top.discountPercent !== undefined) {
        effectivePrice = effectivePrice * (1 - Number(top.discountPercent) / 100);
        appliedTier = top;
      }
    }
  }

  return {
    normalUnitPriceUsd: Number(basePriceUsd),
    effectiveUnitPriceUsd: Number(effectivePrice.toFixed(2)),
    isWholesale: Boolean(appliedTier),
    appliedTier
  };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, 'https://localhost');
      const action = (url.searchParams.get('action') || 'list').toLowerCase();

      if (action === 'detail') {
        const orderId = url.searchParams.get('orderId');
        const orderNum = url.searchParams.get('orderNum');
        if (!orderId && !orderNum) {
          return sendJson(res, 400, { success: false, message: 'orderId ou orderNum requis.' });
        }
        const data = await callCJGet('/shopping/order/getOrderDetail', { orderId, orderNum });
        return sendJson(res, 200, { success: true, data });
      }

      if (action === 'tracking') {
        const orderId = url.searchParams.get('orderId');
        const trackNumber = url.searchParams.get('trackNumber');
        if (!orderId && !trackNumber) {
          return sendJson(res, 400, { success: false, message: 'orderId ou trackNumber requis.' });
        }
        const data = await callCJGet('/logistic/trackInfo', { orderId, trackNumber });
        return sendJson(res, 200, { success: true, data });
      }

      const pageNum = Number(url.searchParams.get('pageNum') || 1);
      const pageSize = Number(url.searchParams.get('pageSize') || 20);
      const status = url.searchParams.get('status') || '';
      const data = await callCJGet('/shopping/order/list', { pageNum, pageSize, status });
      return sendJson(res, 200, { success: true, data });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return sendJson(res, 405, { success: false, message: 'Méthode non autorisée.' });
    }

    const body = await parseJsonBody(req);
    const action = String(body.action || 'create').toLowerCase();

    // Paiement manuel d'une commande déjà créée avec payType = 3
    if (action === 'pay') {
      const orderId = body.orderId;
      if (!orderId) {
        return sendJson(res, 400, { success: false, message: 'orderId obligatoire pour le paiement manuel.' });
      }
      const payResult = await callCJPost('/shopping/pay/payBalance', { orderId });
      await saveOrderToFirebase(orderId, {
        paymentStatus: 'PAID_MANUAL_BALANCE',
        payResult
      });
      return sendJson(res, 200, {
        success: true,
        message: 'Commande payée sur le solde CJ.',
        data: payResult
      });
    }

    // Création / synchronisation d'une commande vers CJdropshipping
    const orderNumber = String(body.orderNumber || `DAK-${Date.now()}`).trim();
    const shipping = body.shippingAddress || {};
    const items = Array.isArray(body.items) ? body.items : [];

    // autoPay = true -> payType = 2 (paiement auto sur solde CJ)
    // autoPay = false -> payType = 3 (création sans paiement immédiat, paiement manuel depuis le dashboard)
    const autoPay = Boolean(body.autoPay);
    const payType = autoPay ? 2 : 3;

    if (!items.length) {
      return sendJson(res, 400, { success: false, message: 'Aucun article fourni dans items.' });
    }

    if (!shipping.customerName || !shipping.countryCode || !shipping.address) {
      return sendJson(res, 400, {
        success: false,
        message: 'Adresse incomplète : customerName, countryCode et address sont requis.'
      });
    }

    const cjProducts = [];
    const pricedItems = [];

    for (const item of items) {
      const vid = String(item.vid || '').trim();
      const sku = item.sku ? String(item.sku).trim() : '';
      const productId = item.productId ? String(item.productId).trim() : null;
      const quantity = Math.max(1, parseInt(item.quantity, 10) || 1);

      if (!vid && !sku) {
        return sendJson(res, 400, { success: false, message: 'Chaque article doit avoir vid ou sku.' });
      }

      const variantInfo = vid
        ? await callCJGet('/product/variant/queryByVid', { vid })
        : await callCJGet('/product/variant/queryBySku', { sku });

      const fbProduct = productId ? await fetchFirebaseData(`products/${productId}`) : null;
      const tiers = item.wholesaleTiers || (fbProduct && fbProduct.wholesaleTiers) || [];

      const cjNormalPrice = Number(variantInfo.variantSellPrice || 0);
      const pricing = resolveWholesaleUnitPrice(cjNormalPrice, quantity, tiers);

      cjProducts.push({
        vid: variantInfo.vid || vid,
        sku: variantInfo.variantSku || sku,
        quantity,
        unitPrice: pricing.effectiveUnitPriceUsd
      });

      pricedItems.push({
        vid: variantInfo.vid || vid,
        sku: variantInfo.variantSku || sku,
        productId: productId || null,
        supplierName: (fbProduct && fbProduct.supplierName) || variantInfo.supplierName || 'CJ_SUPPLIER',
        variantName: variantInfo.variantNameEn || '',
        sizeOrVariant: item.size || item.variantLabel || variantInfo.variantKey || variantInfo.variantNameEn || '',
        quantity,
        normalUnitPriceUsd: pricing.normalUnitPriceUsd,
        appliedUnitPriceUsd: pricing.effectiveUnitPriceUsd,
        isWholesale: pricing.isWholesale,
        lineTotalUsd: Number((pricing.effectiveUnitPriceUsd * quantity).toFixed(2))
      });
    }

    const cjOrderPayload = {
      orderNumber,
      payType,
      logisticName: body.logisticName || '',
      fromCountryCode: (body.fromCountryCode || 'CN').toUpperCase(),
      countryCode: String(shipping.countryCode).toUpperCase(),
      country: shipping.country || '',
      province: shipping.province || shipping.state || '',
      city: shipping.city || '',
      address: shipping.address,
      address2: shipping.address2 || '',
      zip: shipping.zip || shipping.postalCode || '',
      customerName: shipping.customerName,
      phone: shipping.phone || '',
      email: shipping.email || '',
      remark: body.remark || `DAKPRO ÉLITE - ${autoPay ? 'AUTO' : 'MANUEL'}`,
      products: cjProducts
    };

    const createdOrder = await callCJPost('/shopping/order/createOrderV2', cjOrderPayload);
    const cjOrderId = createdOrder.orderId || createdOrder.id || orderNumber;

    const dashboardRecord = {
      orderNumber,
      cjOrderId,
      paymentMode: autoPay ? 'AUTO_BALANCE' : 'MANUAL_APPROVAL',
      payType,
      shippingAddress: shipping,
      items: pricedItems,
      cjResponse: createdOrder
    };

    await saveOrderToFirebase(cjOrderId, dashboardRecord);

    return sendJson(res, 200, {
      success: true,
      paymentMode: dashboardRecord.paymentMode,
      orderNumber,
      cjOrderId,
      items: pricedItems,
      data: createdOrder
    });
  } catch (error) {
    console.error('[DAKPRO CJ ORDERS ERROR]', error);
    return sendJson(res, error.status || 500, {
      success: false,
      message: error.message || 'Erreur lors du traitement de la commande CJ.'
    });
  }
};
