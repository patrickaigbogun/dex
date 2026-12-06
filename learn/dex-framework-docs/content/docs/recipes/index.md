---
title: "Recipes"
description: "Practical, step-by-step guides for common Dex setups and deployment patterns."
---

# Recipes

Once you know the basics of Dex, you will run into projects that ask for a slightly different shape. Maybe your app lives inside a monorepo alongside shared packages, or you want to move your pages to another directory, or you only need to deploy the API side.

Each recipe in this section walks through one specific task from start to finish.

## Available Recipes

- [Custom Project Structure](./custom-structure): Move your pages, layouts, and generated route files into custom folders.
- [Monorepo Setup](./monorepo): Run Dex inside a workspace alongside shared libraries or separate services.
- [API-Only Deployment](./api-only-deploy): Start and deploy the backend without serving frontend pages or static assets.
- [Static Site Generation](./static-generation): Pre-render pages into static HTML during `dex build`.
- [Environment-Specific Config](../config/environment): Separate server secrets from public browser variables across development and production.

## Need Help?

If you run into something unexpected along the way, take a look at the [Troubleshooting](../troubleshooting/) guides or [open an issue](https://github.com/patrickaigbogun/dex/issues).
