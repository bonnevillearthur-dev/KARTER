/* =====================================================================
   aide.js — les bulles d'aide
   ---------------------------------------------------------------------
   Tout élément qui a un attribut data-aide="…" affiche une bulle
   explicative quand on laisse la souris dessus une demi-seconde.
   Ça marche aussi pour les éléments créés plus tard (on écoute toute la page).
   ===================================================================== */

export function activerBullesAide() {
  const bulle = document.getElementById('bulle-aide');
  let minuterie = null;
  let cible = null;

  const cacher = () => {
    clearTimeout(minuterie);
    bulle.hidden = true;
    cible = null;
  };

  document.addEventListener('mouseover', (e) => {
    const element = e.target.closest('[data-aide]');
    if (element === cible) return;
    cacher();
    if (!element) return;
    cible = element;
    minuterie = setTimeout(() => {
      bulle.textContent = element.dataset.aide;
      bulle.hidden = false;
      // On place la bulle sous l'élément, sans sortir de l'écran
      const zone = element.getBoundingClientRect();
      const largeur = bulle.offsetWidth;
      const hauteur = bulle.offsetHeight;
      let x = zone.left + zone.width / 2 - largeur / 2;
      let y = zone.bottom + 8;
      if (y + hauteur > window.innerHeight - 8) y = zone.top - hauteur - 8;
      x = Math.max(8, Math.min(x, window.innerWidth - largeur - 8));
      bulle.style.left = `${x}px`;
      bulle.style.top = `${y}px`;
    }, 550);
  });
  document.addEventListener('mousedown', cacher);
  document.addEventListener('keydown', cacher);
}
