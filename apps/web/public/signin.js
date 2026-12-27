// Shows why the last sign-in did not work (?auth=denied|error|off). Fixed texts only.
(() => {
  const why = new URLSearchParams(location.search).get('auth');
  const text = {
    denied: 'Этого аккаунта Google нет в списке. · This Google account is not on the list. · Acest cont Google nu este pe listă.',
    error: 'Не удалось войти, попробуйте ещё раз. · Sign-in failed, try again. · Conectarea nu a reușit, încercați din nou.',
    off: 'Вход ещё не настроен на сервере. · Sign-in is not set up on the server. · Conectarea nu este configurată pe server.',
  }[why];
  const el = document.getElementById('msg');
  if (text && el) { el.textContent = text; el.hidden = false; }
})();
