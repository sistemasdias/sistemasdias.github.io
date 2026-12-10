// Configuração do site: preencher antes de publicar.
var CONFIG = {
  // Somente dígitos, com 55 + DDD + número. Ex.: "5511999999999". Vazio = botão leva à seção de contato.
  whatsapp: "5517982113940",
  whatsappMensagem: "Olá! Gostaria de agendar uma avaliação com a Dra. Anna Carolina.",
  // Agenda online do sistema (já existente).
  agendaUrl: "https://anna-carolina.sistemasdias.com.br/agenda-online.html"
};

(function () {
  document.querySelectorAll("[data-agendar]").forEach(function (a) {
    a.href = CONFIG.agendaUrl;
    a.rel = "noopener";
  });
  document.querySelectorAll("[data-whats]").forEach(function (a) {
    if (/^\d{12,13}$/.test(CONFIG.whatsapp)) {
      a.href = "https://wa.me/" + CONFIG.whatsapp + "?text=" + encodeURIComponent(CONFIG.whatsappMensagem);
      a.target = "_blank";
      a.rel = "noopener";
    }
  });
  var btn = document.getElementById("menuBtn"), menu = document.getElementById("menu");
  function fechar() { menu.classList.remove("aberto"); btn.setAttribute("aria-expanded", "false"); }
  btn.addEventListener("click", function () {
    var aberto = menu.classList.toggle("aberto");
    btn.setAttribute("aria-expanded", aberto ? "true" : "false");
  });
  menu.addEventListener("click", function (e) { if (e.target.tagName === "A") fechar(); });
})();
