# Connect ChatGPT (OpenAI) to read scanned invoices

Fishtape reads most supplier invoices by itself, for free. A scan or a phone photo has no text in it, so an AI account has to read the picture. If your company uses OpenAI, add your own key here and Fishtape reads those with it. You check the result before anything is filed.

About 10 minutes. You need to be an owner or admin in Fishtape. It works on every plan.

## What it costs

A ChatGPT subscription does not include this: OpenAI bills API use separately, by the token (roughly, per word read and written). Fishtape uses GPT-6.2 Sol, at $2 per million tokens in and $10 per million out, in US dollars, checked 2026-12-25. A one-page invoice is usually a few cents or less. Check [OpenAI's pricing page](https://developers.openai.com/api/docs/pricing) for current prices.

Fishtape also stops at your company's own monthly AI cap (Assistant > spending cap).

## 1. Create an OpenAI API account

1. Go to [platform.openai.com](https://platform.openai.com) and sign in, or sign up with your work email.
2. Open **Settings > Billing**, add a payment method and buy a small amount of credit.
3. Open **Settings > Limits** and set a monthly budget you are comfortable with.

## 2. Create an API key

1. Open **API keys > Create new secret key**. Name it `Fishtape`.
2. If you choose restricted permissions, allow **Models (read)** and **Responses (write)**.
3. Copy the key. It starts with `sk-` and is shown once.
4. In Fishtape, open **Integrations > OpenAI (ChatGPT)**, paste it and press **Save**. You should see "Connected."

## Good to know

- Only the invoice you ask it to read is sent. Your customers, jobs and prices are not.
- Fishtape asks OpenAI not to keep the answer for later use.
- With more than one AI account connected, pick the one that reads invoices in **Parts & prices > Settings**.
- If you ever think the key leaked, delete it at OpenAI, create a new one and paste it here.
- Disconnecting here deletes the key from Fishtape.

> **Ask us to set this up.** We can set up the account, a spending limit and the key with you, for a flat fee quoted up front. Included with Enterprise. [Email us](mailto:setup@fishtapehq.com?subject=Please%20set%20up%20ChatGPT) or press **Ask us to set this up** on the card.
