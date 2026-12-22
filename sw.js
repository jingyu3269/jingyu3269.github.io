/* 站点加速 Service Worker
 * 策略：
 *  - 页面导航（index.html 及 ?a= 深链）：网络优先 + 缓存兜底（2s 超时）
 *    —— 保证改版后重新打开就看到最新内容；境外节点抖动时 2s 内回退缓存，不再干等
 *  - articles.js / g/ 分站页：SWR —— 缓存秒回，后台静默更新
 *  - 图片等静态资源：缓存优先（内容带 hash 语义，基本不变）
 *  - 统计接口等第三方请求：完全不接管
 */
var CACHE = 'gg-v34';
/* 站点部署在根路径（主站 github.io 与 CF 镜像 workers.dev 均为根），
   这里必须用根路径：早期的 /game-guide/ 前缀是本地目录名遗留，线上不存在，
   导致预缓存全部落空、文章与图片完全不走缓存。 */
var SWR_URLS = ['/', '/index.html', '/stats.html', '/assets/articles.js', '/assets/bg.webp', '/assets/mascot-cake-v2.webp', '/assets/cover-yongheng-v2.webp', '/assets/cover-qlzw.webp', '/assets/icon-qlzw-v2.webp', '/assets/cover-jzpx.webp', '/assets/icon-jzpx.webp', '/assets/cover-edljh.webp', '/assets/icon-edljh.webp'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      /* 预缓存核心文件：第一次访问后，之后断网/慢网也能秒开 */
      return Promise.all(SWR_URLS.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k !== CACHE ? caches.delete(k) : null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== location.origin) return;      // 第三方（统计接口）不接管

  /* 页面导航：网络优先拿最新版，超时/失败才回退缓存。
     缓存 key 用去掉 query 的 path（?a=xxx 深链由页面 JS 自己处理）。 */
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').indexOf('text/html') >= 0) {
    var path = url.pathname;
    path = (path === '/' || path === '/index.html') ? '/' : path;
    e.respondWith(netFirst(req, path));
    return;
  }
  /* 文章数据与分站页：SWR */
  var p = url.pathname;
  if (p === '/assets/articles.js' || p.indexOf('/g/') === 0) {
    e.respondWith(swr(req));
    return;
  }
  /* 其余同站资源（图片/css）：缓存优先 */
  if (p.indexOf('/assets/') === 0 || p === '/robots.txt' || p === '/sitemap.xml') {
    e.respondWith(
      caches.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.status === 200) {
            var cp = res.clone();
            caches.open(CACHE).then(function (c) { c.put(req, cp); });
          }
          return res;
        });
      })
    );
  }
});

/* 网络优先：先取网络最新版，3.5 秒超时或失败则回退缓存；成功后写回缓存 */
function netFirst(req, cacheKey) {
  var net = fetch(req).then(function(res){
    if(res && res.status === 200){
      var cp = res.clone();
      caches.open(CACHE).then(function(c){ c.put(cacheKey, cp); });
    }
    return res;
  });
  /* 2s 超时：境外节点偶发 19~30s 抖动，尽快回退缓存让回访用户看到内容；
     网络正常时（<0.8s）仍走网络拿最新，SWR 后台会继续更新缓存。 */
  var timeout = new Promise(function(resolve){ setTimeout(function(){ resolve(null); }, 2000); });
  return Promise.race([net, timeout]).then(function(res){
    if(res) return res;
    return caches.match(cacheKey).then(function(hit){ return hit || net; });
  }).catch(function(){ return caches.match(cacheKey); });
}

/* stale-while-revalidate：缓存秒回 + 后台更新（仅用于文章数据/分站） */
function swr(req) {
  return caches.open(CACHE).then(function (c) {
    return c.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.status === 200) c.put(req, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    });
  });
}
