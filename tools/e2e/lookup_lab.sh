#!/usr/bin/env bash
# An addons path for tools/e2e/lookup.cjs: Product Lookup, and lookup_fake that keeps every request on this
# machine. lookup_fake is made here and not kept as a module, so nobody installs it by mistake.
# Usage: tools/e2e/lookup_lab.sh FOLDER, then install pan_product_lookup,lookup_fake with FOLDER as addons path.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
to="${1:?which folder}"
mkdir -p "$to/lookup_fake"
rm -rf "$to/pan_product_lookup"
cp -r "$here/pan_product_lookup" "$to/"
cp "$here/tools/e2e/lookup_fake.py" "$to/lookup_fake/__init__.py"
echo '{"name": "Product Lookup: fake services", "version": "19.0.1.0.0", "author": "Pantalytics B.V.", "license": "LGPL-3", "depends": ["pan_product_lookup"]}' \
  >"$to/lookup_fake/__manifest__.py"
