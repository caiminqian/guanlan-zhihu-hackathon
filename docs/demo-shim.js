// Guanlan static demo shim: maps the live API paths to snapshot JSON files.
// Generated 2026-12-05T02:35:14.102Z; 9 preset topics.
window.GUANLAN_DEMO_FILES = {
  "怎样看待腾讯向员工致歉，取消对外部模型额度比例限制，承认前期调研不充分？": "t01.json",
  "如何看待『中国光学工程学会』用「修仙」讲解物理爆火后，官方却突然叫停该项目？": "t02.json",
  "DeepSeek 明确高危领域达标模型无充足安全缓冲证据将停止开源，落地难点有哪些？": "t03.json",
  "如何评价“全面实行中小学生每天一节体育课”？": "t04.json",
  "如何看待马斯克离开深圳，突访上海？": "t05.json",
  "如何看待AI取代程序员": "t06.json",
  "酒店的浴室为什么大多是透明的？": "t07.json",
  "VOGUE 编辑搭优衣库被网友嘲精致土，时尚编辑为什么也会被嘲土？你觉得这样搭好看吗？": "t08.json",
  "如何评价《一人之下》最新话：黑管儿就是张楚岚的爹？": "t09.json"
};
window.GUANLAN_DEMO_AT = "2026-12-05T02:35:14.102Z";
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
