import { createStyleLint } from "stablekit.ts/stylelint";

export default createStyleLint({
  ignoreTypes: ["html", "body"],
  runtimeTokens: ["--col-center", "--stack-gap", "--grid-min"],
  files: ["src/styles/**/*.css"],
});
