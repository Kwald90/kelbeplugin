# Connect Google Gemini to read scanned invoices

Fishtape reads most supplier invoices by itself, for free. A scan or a phone photo has no text in it, so an AI account has to read the picture. If your company uses Google Gemini, add your own key here and Fishtape reads those with it. You check the result before anything is filed.

About 5 minutes. You need to be an owner or admin in Fishtape. It works on every plan.

## What it costs

Google bills by the token (roughly, per word read and written). Fishtape uses Gemini 3.8 Flash. In US dollars per million tokens, checked 2026-12-25:

| When | In | Out |
| --- | --- | --- |
| Until December 31, 2026 | $0.75 | $3.75 |
| From January 1, 2027 | $1.50 | $7.50 |

A one-page invoice is usually about a cent. Check [Google's pricing page](https://aistudio.google.com/docs/pricing) for current prices.

Google also has a free tier, but it says it uses what you send on the free tier to improve its products. For supplier invoices, use a key with billing turned on.

## 1. Create a key

1. Go to [aistudio.google.com](https://aistudio.google.com) and sign in with your work Google account.
2. Open **API keys > Create API key** and choose or create a project.
3. Turn on billing for that project, and set a budget alert in Google Cloud.
4. Copy the key.
5. In Fishtape, open **Integrations > Google Gemini**, paste it and press **Save**. You should see "Connected."

## Good to know

- Only the invoice you ask it to read is sent. Your customers, jobs and prices are not.
- With more than one AI account connected, pick the one that reads invoices in **Parts & prices > Settings**.
- If you ever think the key leaked, delete it in Google AI Studio, create a new one and paste it here.
- Disconnecting here deletes the key from Fishtape.

> **Ask us to set this up.** We can set up the account, a spending limit and the key with you, for a flat fee quoted up front. Included with Enterprise. [Email us](mailto:setup@fishtapehq.com?subject=Please%20set%20up%20Gemini) or press **Ask us to set this up** on the card.
