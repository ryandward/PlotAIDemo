import tsParser from '@typescript-eslint/parser'
import { createArchitectureLint } from 'stablekit.ts/eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'src/lib/**', 'src/data/**', 'src/App.tsx']),

  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
  },

  createArchitectureLint({
    stateTokens: [],
    variantProps: [],
    banColorUtilities: false,
    files: ['src/chapters/**/*.{tsx,ts}', 'src/Walkthrough.tsx', 'src/main.tsx'],
  }),
])
