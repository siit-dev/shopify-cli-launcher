# Shopify CLI Launcher

The launcher checks the Shopify CLI on `PATH` and adapts theme command JSON across supported versions. It requires Node.js 20 or later and supports stable Shopify CLI 3.94.3, 4.9.0 and later in v4, and all v5 releases.

```sh
npm install --save-exact @smartimpact-it/shopify-cli-launcher@1.0.0
npx shopify-cli-launcher version
```

Run `shopify-cli-launcher` with no arguments to check the installed version. With arguments, the launcher forwards Shopify CLI's output and exit status. For `theme check` on CLI 5.1 or later it enables custom checks by default and respects an explicit `--no-allow-custom-checks`.

CommonJS callers can use `assertShopifyCli()` to check the version, `runShopifyJson(args, environment)` to read normalized theme command results, or `runCli(args)` to invoke the command-line passthrough. `runCli` sets the calling process's exit status on failure or after a forwarded command.
