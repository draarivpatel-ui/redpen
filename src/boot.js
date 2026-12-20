(function () {
  if (/^https?:$/.test(window.location.protocol)) {
    var manifest = document.createElement('link');
    manifest.rel = 'manifest';
    manifest.href = './manifest.webmanifest';
    document.head.appendChild(manifest);
  }
  var script = document.createElement('script');
  if (window.location.protocol === 'file:') {
    script.src = './src/file-fallback.js';
  } else {
    script.type = 'module';
    script.src = './src/app.js?v=2026-12-20-15';
  }
  document.body.appendChild(script);
}());
