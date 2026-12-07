(function () {
  if (window.WebAssembly) return;
  // 没摄像头或 WebGL2 后面还能降级，连 WebAssembly 都不支持就直接挡掉
  var markup =
    '<div style="font:400 14px/1.5 Inter,system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#ffffff;color:#171a20;text-align:center;padding:20px">' +
    '<div><h1 style="font-size:24px;font-weight:500;margin:0 0 12px">浏览器兼容性不足</h1>' +
    '<p>当前浏览器不支持 WebAssembly，无法运行本系统。<br>请使用最新版 Chrome 或 Edge 浏览器。</p></div></div>';
  document.body.innerHTML = markup;
})();
