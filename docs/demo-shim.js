// Guanlan static demo shim: maps the live API paths to snapshot JSON files.
// Generated 2026-12-07T00:19:05.806Z; 7 preset topics.
window.GUANLAN_DEMO_FILES = {
  "巩俐 20 年前曾称电视剧制作比较粗糙，如今却官宣主演个人首部剧集，是什么促使她改变选择？": "t01.json",
  "「天使女孩」蓝妮妮账号停更数月，家人称孩子大了不愿被拍，但没收入焦虑孩子未来，这种困境有啥办法解决吗？": "t02.json",
  "网友拆快递手脚脸被玻璃纤维扎伤，商家赔600元，合理吗？暴露了背后哪些问题？被玻璃纤维扎伤后应怎么办？": "t03.json",
  "如何评价大型运投无人机「长鹰-8」？应用上有哪些想象空间？": "t04.json",
  "如何看待AI取代程序员": "t05.json",
  "酒店的浴室为什么大多是透明的？": "t06.json"
  "美航逼华人女子从头等舱降舱给白人让座，事后仅额外补偿300美元旅行抵用金，这合理吗？当事人该如何维权？": "t07.json",
};
window.GUANLAN_DEMO_AT = "2026-12-07T00:19:05.806Z";
(function () {
  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    if (url.indexOf("/api/board") === 0) return origFetch("data/board.json", init);
    if (url.indexOf("/api/hot") === 0) return origFetch("data/hot.json", init);
    if (url.indexOf("/api/topic") === 0) {
      var q = "";
      try { q = new URL(url, location.href).searchParams.get("q") || ""; } catch (e) {}
      var file = window.GUANLAN_DEMO_FILES[q];
      if (file) return origFetch("data/topics/" + file, init);
      var body = JSON.stringify({ demoMissing: true, q: q, items: [], globalItems: [], spectrum: null, pro: null, con: null });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    return origFetch(input, init);
  };
})();
