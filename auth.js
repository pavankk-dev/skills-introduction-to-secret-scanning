/* Sign-in for cloud mode (Supabase Auth). Loaded by index.html before app.js. */
window.HDT_startCloud = async function (ctx) {
  const { cfg, $, setText, showApp, showAuth, load } = ctx;
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  ctx.setClient(sb);
  const msg = (t) => setText('authMsg', t);
  const creds = () => ({ email: $('authEmail').value.trim(), password: $('authPass').value });
  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault(); msg('Signing in…');
    const { error } = await sb.auth.signInWithPassword(creds());
    msg(error ? error.message : '');
  });
  $('btnSignUp').addEventListener('click', async () => {
    if (!$('authForm').reportValidity()) return;
    msg('Creating account…');
    const { data, error } = await sb.auth.signUp({ ...creds(), options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) msg(error.message);
    else if (!data.session) msg('Account created. Check your email for the confirmation link, then sign in.');
    else msg('');
  });
  $('btnSignOut').hidden = false;
  $('btnSignOut').addEventListener('click', () => sb.auth.signOut());
  const onSession = (session) => {
    const u = (session && session.user) || null;
    const prev = ctx.getUser();
    const changed = (u ? u.id : null) !== (prev ? prev.id : null);
    ctx.setUser(u);
    if (u) { setText('whoami', u.email || ''); showApp(); if (changed) load(); }
    else { showAuth(); }
  };
  sb.auth.onAuthStateChange((_ev, session) => setTimeout(() => onSession(session), 0));
  const { data } = await sb.auth.getSession();
  onSession(data.session);
  return sb;
};
