/** Who I am on the dev server of this computer, where there is no sign-in. The real site does not look at it. */
const PERSON = 'lists.person';
export const localPerson = {
  get: () => { try { return sessionStorage.getItem(PERSON) ?? ''; } catch { return ''; } },
  set: (v: string) => { try { sessionStorage.setItem(PERSON, v); } catch { /* ignore */ } },
};
/** The headers of a question to our own server. */
export const askHeaders = () => ({ 'content-type': 'application/json', ...(localPerson.get() ? { 'x-local-person': localPerson.get() } : {}) });
