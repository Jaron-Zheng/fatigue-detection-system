(function () {
  if (window.WebAssembly) return;
  // 缺摄像头或 WebGL2 走 preflight 降级，连 wasm 都没有就直接拦住
  var html =
    '<div style="font:400 14px/1.5 Inter,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#ffffff;color:#171a20;text-align:center;padding:20px">' +
    '<div><h1 style="font-size:24px;font-weight:500;margin:0 0 12px">浏览器兼容性不足</h1>' +
    '<p>当前浏览器不支持 WebAssembly，无法运行本系统。<br>请使用最新版 ' +
    '<a href="https://www.google.com/chrome/" style="color:#0071e3">Chrome</a> 或 ' +
    '<a href="https://www.microsoft.com/edge" style="color:#0071e3">Edge</a> 浏览器。</p></div></div>';
  document.body.innerHTML = html;
})();
