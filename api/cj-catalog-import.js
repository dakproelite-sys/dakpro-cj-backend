'use strict';

/**
 * DAKPRO ÉLITE — IMPORT COMPLET CATALOGUE CJ (CATÉGORIES, PRODUITS, DESCRIPTIONS & VARIANTES)
 * Vercel Serverless Function
 * Fichier : api/cj-catalog-import.js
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
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      v.forEach(item => url.searchParams.append(k, String(item)));
    } else {
      url.searchParams.set(k, String(v));
    }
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

async function saveToFirebase(path, payload) {
  if (!FIREBASE_DB_URL) return false;
  try {
    const authSecret = process.env.FIREBASE_DB_SECRET ? `?auth=${process.env.FIREBASE_DB_SECRET}` : '';
    const url = `${FIREBASE_DB_URL}/${path.replace(/^\/+/, '')}.json${authSecret}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return res.ok;
  } catch (err) {
    console.warn(`[Firebase Save Warning] ${path}:`, err.message);
    return false;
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

function normalizeProductBundle(detailData, variantsList = []) {
  const detail = detailData || {};
  const variants = Array.isArray(variantsList)
    ? variantsList
    : Array.isArray(detail.variantList)
      ? detail.variantList
      : [];

  return {
    pid: detail.pid || detail.id || null,
    productSku: detail.productSku || detail.sku || null,
    title: detail.productNameEn || detail.productName || '',
    categoryId: detail.categoryId || null,
    categoryName: detail.categoryName || '',
    description: detail.description || detail.productDescription || '',
    images: Array.isArray(detail.productImageSet)
      ? detail.productImageSet
      : detail.productImage
        ? [detail.productImage]
        : [],
    sellPriceUsd: Number(detail.sellPrice || 0),
    supplierId: detail.supplierId || null,
    variants: variants.map(v => ({
      vid: v.vid || null,
      sku: v.variantSku || null,
      name: v.variantNameEn || v.variantName || '',
      key: v.variantKey || '',
      priceUsd: Number(v.variantSellPrice || v.sellPrice || detail.sellPrice || 0),
      image: v.variantImage || null,
      weightGrams: v.variantWeight || null
    })),
    syncedAt: new Date().toISOString()
  };
}

async function fetchFullProduct(pid) {
  const [detailData, variantsData] = await Promise.all([
    callCJGet('/product/query', { pid, features: 'enable_description,enable_category' }),
    callCJGet('/product/variant/query', { pid }).catch(() => [])
  ]);
  return normalizeProductBundle(detailData, variantsData);
}

module.exports = async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, 'https://localhost');
      const action = (url.searchParams.get('action') || 'categories').toLowerCase();

      if (action === 'categories') {
        const categories = await callCJGet('/product/getCategory');
        if (url.searchParams.get('save') === 'true') {
          await saveToFirebase('cj_catalog/categories', {
            items: categories,
            updatedAt: new Date().toISOString()
          });
        }
        return sendJson(res, 200, { success: true, data: categories });
      }

      if (action === 'product') {
        const pid = url.searchParams.get('pid');
        if (!pid) {
          return sendJson(res, 400, { success: false, message: 'Paramètre pid requis.' });
        }
        const product = await fetchFullProduct(pid);
        if (url.searchParams.get('save') === 'true' && product.pid) {
          await saveToFirebase(`cj_catalog/products/${encodeURIComponent(product.pid)}`, product);
        }
        return sendJson(res, 200, { success: true, data: product });
      }

      const page = Math.min(1000, Math.max(1, Number(url.searchParams.get('page') || 1)));
      const size = Math.min(50, Math.max(1, Number(url.searchParams.get('size') || 10)));
      const keyWord = url.searchParams.get('keyWord') || url.searchParams.get('keyword') || '';
      const categoryId = url.searchParams.get('categoryId') || '';

      const listData = await callCJGet('/product/listV2', {
        page,
        size,
        keyWord,
        categoryId,
        features: 'enable_description,enable_category'
      });

      return sendJson(res, 200, { success: true, data: listData });
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return sendJson(res, 405, { success: false, message: 'Méthode non autorisée.' });
    }

    const body = await parseJsonBody(req);
    const saveToDb = body.saveToFirebase !== false;
    const pids = Array.isArray(body.pids) ? body.pids.map(String).filter(Boolean) : [];

    let targetPids = pids;

    if (!targetPids.length) {
      const page = Math.min(1000, Math.max(1, Number(body.page || 1)));
      const size = Math.min(20, Math.max(1, Number(body.size || 5)));
      const listData = await callCJGet('/product/listV2', {
        page,
        size,
        keyWord: body.keyWord || body.keyword || '',
        categoryId: body.categoryId || '',
        features: 'enable_description,enable_category'
      });

      const rawItems = Array.isArray(listData?.content)
        ? listData.content
        : Array.isArray(listData?.list)
          ? listData.list
          : [];

      targetPids = rawItems
        .map(p => p.pid || p.id)
        .filter(Boolean)
        .slice(0, size);
    }

    const imported = [];
    const errors = [];

    for (const pid of targetPids) {
      try {
        const bundle = await fetchFullProduct(pid);
        if (saveToDb && bundle.pid) {
          await saveToFirebase(`cj_catalog/products/${encodeURIComponent(bundle.pid)}`, bundle);
        }
        imported.push(bundle);
      } catch (err) {
        errors.push({ pid, message: err.message });
      }
    }

    return sendJson(res, 200, {
      success: true,
      importedCount: imported.length,
      errorCount: errors.length,
      products: imported,
      errors
    });
  } catch (error) {
    console.error('[DAKPRO CJ CATALOG IMPORT ERROR]', error);
    return sendJson(res, error.status || 500, {
      success: false,
      message: error.message || 'Erreur lors de l\'importation du catalogue CJ.'
    });
  }
};
