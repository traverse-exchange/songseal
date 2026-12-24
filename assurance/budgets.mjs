/**
 * Memory budgets are a quarter or more above what was measured on 24 December 2026, because it hardly varies.
 * Time budgets are about five times what was measured, because CI machines do vary. They catch work that grew out of
 * proportion, not small slowdowns.
 */
export default {
  "seal a 5-minute song": { mb: 200, seconds: 5 },
  "seal the longest song allowed": { mb: 1150, seconds: 10 },
  "open a 5-minute song": { mb: 20, seconds: 2 },
  "open a 5-minute song with the wrong password": { mb: 20, seconds: 4 },
  "open the longest song allowed": { mb: 20, seconds: 3 },
  "refuse a v4 song that claims to be full of message": { mb: 45, seconds: 180 },
  "refuse a v2 song that claims to be full of message": { mb: 45, seconds: 50 },
  "refuse a v1 song that claims to be full of message, with any password": { mb: 45, seconds: 180 },
  "refuse a WAV that claims more sound than it holds": { mb: 10, seconds: 1 },
  "refuse a WAV longer than the limit": { mb: 15, seconds: 1 },
  "seal and open the largest vault allowed": { mb: 160, seconds: 6 },
  "refuse a vault that asks for a slow password step": { mb: 10, seconds: 1 },
};
