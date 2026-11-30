/* ============================================================
 * 本地后端适配器 —— 与 WorkBuddyCloud SDK 同接口，内部改走本地 REST API
 * 原云端 endpoint: https://xuedaodao-edu.app.workbuddy.host
 * 现本地 endpoint: http://127.0.0.1:8000 （同源，由 Python 后端托管页面）
 * 用法：把 index.html 中的 <script src="cloud-sdk.js"> 换成 cloud-adapter.js
 * ============================================================ */
var WorkBuddyCloud = (function () {
  'use strict';
  var API = ''; // 同源相对路径，页面由本地后端托管

  function ApiError(message, code) {
    this.message = message || '请求失败'; this.code = code || 'ERROR'; this.error = true;
  }

  async function call(path, options) {
    options = options || {};
    var init = { method: options.method || 'GET', headers: { 'Content-Type': 'application/json' } };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);
    var token = '';
    try { token = sessionStorage.getItem('xdd_token') || localStorage.getItem('xdd_token') || ''; } catch (e) {}
    if (token) init.headers['Authorization'] = 'Bearer ' + token;
    var resp;
    try {
      resp = await fetch(API + path, init);
    } catch (e) {
      throw new ApiError('无法连接本地服务器，请确认后端已启动（http://127.0.0.1:8000）', 'NETWORK');
    }
    var json;
    try { json = await resp.json(); } catch (e) { throw new ApiError('服务器返回格式错误', 'BAD_RESPONSE'); }
    if (json && json.error) {
      var e2 = new ApiError(json.error.message || '请求失败', json.error.code);
      throw e2;
    }
    return json;
  }

  // --------- 查询构造器：模拟 cloud.database.from(...).select/insert/update/eq/maybeSingle ---------
  function currentAccountOwner() {
    try {
      var raw = localStorage.getItem('xdd_account_v1') || sessionStorage.getItem('xdd_account_v1');
      var o = raw ? JSON.parse(raw) : null;
      return o && o.username ? o.username : 'demo';
    } catch (e) { return 'demo'; }
  }

  function Query(table) {
    this._table = table; this._op = 'select'; this._row = null; this._eq = null;
    var self = this;
    this.select = function () { self._op = 'select'; return self; };
    this.insert = function (row) { self._op = 'insert'; self._row = row; return self; };
    this.update = function (row) { self._op = 'update'; self._row = row; return self; };
    this.eq = function (k, v) { self._eq = { k: k, v: v }; return self; };
    this.maybeSingle = async function () {
      if (self._table === 'user_profiles') {
        var owner = currentAccountOwner();
        var r = await call('/api/profile?owner=' + encodeURIComponent(owner), { method: 'GET' });
        var arr = r && r.data ? r.data : [];
        return { data: Array.isArray(arr) && arr.length ? arr[0] : null, error: null };
      }
      return { data: null, error: null };
    };
    // 让 await query 能拿到结果（insert/update/select 均以 Promise 形式返回 {data,error}）
    this.then = function (resolve, reject) {
      return self._execute().then(resolve, reject);
    };
    this._execute = async function () {
      if (self._table === 'user_profiles' && (self._op === 'insert' || self._op === 'update')) {
        var row = Object.assign({}, self._row || {});
        if (!row._owner) row._owner = currentAccountOwner();
        try {
          var r = await call('/api/profile', { method: 'POST', body: row });
          return { data: r && r.data ? r.data : [], error: null };
        } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
      }
      return { data: [], error: null };
    };
  }

  function createWorkBuddyCloud() {
    return {
      database: {
        // 账号函数：account_check -> /api/account/check
        rpc: async function (name, args) {
          var apiName = String(name).replace(/^account_/, '').replace(/_/g, '_');
          try {
            var r = await call('/api/account/' + apiName, { method: 'POST', body: args || {} });
            return { data: r, error: null };
          } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
        },
        from: function (table) { return new Query(table); }
      },
      auth: {
        getSession: async function () {
          var r;
          try { r = await call('/api/auth/session', { method: 'GET' }); }
          catch (e) { return { data: null, error: { message: e.message } }; }
          return { data: r && r.data ? r.data : null, error: null };
        },
        sendOtp: async function (params) {
          var r = await call('/api/auth/otp/send', { method: 'POST', body: { email: params.email } });
          // 本地演示：把验证码写入提示，方便用户完成连接
          try {
            var d = r && r.data ? r.data : {};
            window.__DEV_OTP_CODE__ = d.devCode;
            var msg = document.getElementById('cloudMsg');
            if (msg && d.devCode) msg.setAttribute('data-devcode', d.devCode);
          } catch (e) {}
          return r;
        },
        verifyOtp: async function (params) {
          var r = await call('/api/auth/otp/verify', {
            method: 'POST',
            body: { email: params.email, verificationId: params.verificationId, token: params.token, isExistingUser: params.isExistingUser }
          });
          if (r && r.data && r.data.token) {
            try {
              sessionStorage.setItem('xdd_token', r.data.token);
              localStorage.setItem('xdd_token', r.data.token);
            } catch (e) {}
          }
          return r;
        },
        signOut: async function () {
          try { await call('/api/auth/logout', { method: 'POST', body: {} }); } catch (e) {}
          try { sessionStorage.removeItem('xdd_token'); localStorage.removeItem('xdd_token'); } catch (e) {}
          return { error: null };
        }
      }
    };
  }

  // 供页面启动时从数据库拉取全量业务数据
  async function fetchBootstrap(owner) {
    var path = '/api/bootstrap';
    if (owner) path += '?owner=' + encodeURIComponent(owner);
    var r = await call(path, { method: 'GET' });
    return r && r.data ? r.data : null;
  }

  return { createWorkBuddyCloud: createWorkBuddyCloud, fetchBootstrap: fetchBootstrap, CloudFetch: call };
})();
