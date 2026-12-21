# Documentation Style Guide

Welcome to the project documentation. This guide describes how to write clear,
maintainable Markdown files for the repository.

## Writing conventions

- Start each document with a single level-one heading.
- Use descriptive links to official documentation only.
- Keep lines short and paragraphs focused on one idea.
- Prefer fenced code blocks with an explicit language identifier.

## Example

```js
import { analyzeDocument } from 'md-hygiene-audit';

const result = analyzeDocument('# Hello\n\nDocumentation body.', 'hello.md');
console.log(result.riskScore, result.severity);
```

## Review checklist

1. Confirm that the document explains a real feature or procedure.
2. Remove unused assets and duplicate paragraphs.
3. Verify that external references are relevant to the topic.
