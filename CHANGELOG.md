# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [v1.1.0] - 2026-12-28

### Added

- [APIs]
  - `GET - /health` returns the service status and its uptime in whole seconds.

## [v1.0.0] - 2026-12-28

### Added

- [APIs]
  - `GET - /` returns the text `Hello World! !!!!`.
- [Docs]
  - Added a README covering setup, the root endpoint, the `PORT` setting and test commands.
- [Others]
  - Added a NestJS 12 application that requires Node.js 20.19 or later.
  - Added the optional `PORT` environment variable to change the port the service listens on, which defaults to 3000.
  - Added a GitHub Actions workflow and script that use Claude Code to write a `CHANGELOG.md` entry when a version tag is pushed, then commit it to `main`.
  - Added the `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY` and `CHANGELOG_MODEL` environment variables to configure sign-in and model choice for changelog generation.
