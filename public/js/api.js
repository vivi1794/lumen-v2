/**
 * 极简 API 客户端：统一错误处理，带上 Cookie 与设备指纹
 * ---------------------------------------------------------------
 * 设备指纹（X-Device-Id）是**反作弊的旁路证据**，不是鉴权：
 * 拿不到 localStorage（隐私模式）时就不带，请求照常发出。
 * 一旦把它写成「没有就拒绝」，隐私模式用户就整站不能投票了。
 */
const DEVICE_KEY = 'lumen-device-id';

function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return '';
  }
}

export async function api(path, { method = 'GET', body } = {}) {
  const device = deviceId();
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(device ? { 'x-device-id': device } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok || (data && data.ok === false)) {
    const err = new Error((data && data.error) || `请求失败（${res.status}）`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data || {};
}
