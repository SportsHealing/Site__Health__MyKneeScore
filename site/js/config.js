// My Knee Score's site configuration for the reused template modules (Site__Template__Health-Check, pinned in README).
// No secrets belong here: an OAuth client ID is public by design. clientId is SportsHealing's own Web client
// "MyKneeScore website", in the Google Cloud project "MyKneeScore" (project number in clientProject).
// Off this origin the Google Drive panel stays hidden and the page works exactly as the original.
export const config = Object.freeze({
  mode: 'google',
  origin: 'https://test.mykneescore.com',
  clientId: '562680344850-ta7ae6k20s1hv8jnl4h8knb1vra8fki9.apps.googleusercontent.com',
  clientProject: '562680344850',
  storePrefix: 'mykneescore',
  spreadsheetTitle: 'My Knee Score results',
  painTitle: 'My Knee Score (not used)',
  responseLabel: /^(Short Knee Score|My Knee Score profile)$/,
  productName: 'My Knee Score',
  // Phase one: no sharing with a doctor or anyone else (Dinis, 13 Dec 2026, cl-1.health.conductor's decisions.md 3dc1c55).
  sharing: false,
  // Keep the sign-in in this tab across a reload, sealed, for up to an hour (Dinis, 14 Dec 2026). privacy.html says so.
  staySignedIn: true,
});
