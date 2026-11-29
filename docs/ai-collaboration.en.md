# AI Collaboration Statement

**English** · [繁體中文](ai-collaboration.md)

PaperReader is directed by one human developer, and its code, tests and documentation are written mainly by AI models. This document explains who does what, what that means for you, and which features of the app use AI.

## Who does what

| | What they do |
|---|---|
| The developer (a person) | Decides the product's direction and scope; makes every trade-off; tries the app on real phones and emulators and accepts the result; keeps the signing key and any service keys; approves every public release (pushing to the public repository, creating a Release) |
| AI models | Write code, tests and documentation; research the literature and mature projects and summarize the approaches; independently review code and specifications written by other AI agents; run the checks and report the results |

The models are Anthropic's Claude family, working through Claude Code. One agent takes one job at a time, each with a defined scope. The developer does not write code, so there is no "human-written, AI-assisted" part to separate out: the person's role is deciding and accepting.

## What this means for you

- **Expect the kinds of mistakes AI makes.** The code goes through type checking, linting, automated tests, dependency vulnerability and license checks and a secret scan, and the main flows have been walked through on an emulator with real touch input. It has not had a third-party security audit or an independent code review by an outside organization. During 0.x, features and file formats may change.
- **Your data stays your files.** The library is ordinary folders and files on your device, with no account or cloud behind it. Even if the project stops being maintained, your papers, highlights and notes remain readable.
- **Commits do not mark AI authorship one by one.** The public repository has one commit per release and carries no co-author trailers; this statement is the record.
- **The license is unchanged.** The project is licensed under the [Apache License 2.0](../LICENSE); third-party components and their licenses are listed on the app's "About" page and in [`NOTICE`](../NOTICE).

## AI features inside the app

- **Translation and AI key notes** use the service you choose and your own key (Anthropic, OpenAI, Google Gemini, DeepL, Google Cloud Translation, or a compatible endpoint), or an offline translation model you download and run on the device. The app does not bundle or host any AI account. Before every request it shows which service the text goes to and what is sent, and sends nothing without your consent; see the [privacy notes](privacy.en.md).
- **AI-generated content is marked "unproofread".** Translations and key notes can be wrong. Each key point carries the page number in the original and its quotation is checked locally; tapping a point takes you to that page, and you mark it proofread yourself.

## Contributing

You are welcome to use AI tools to help write a contribution. Please read it yourself, run the checks in [`CONTRIBUTING.md`](../CONTRIBUTING.md) before submitting, and say in the pull request which parts were AI-assisted.
