{
  "name": {{packageName|json}},
  "version": {{version|json}},
  "type": "module",
  "description": {{description|json}},
  "engines": {
    "dsh": {{dshRange|json}}
  },
  "exports": {{manifestExports}},
  "files": {{manifestFiles}},
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml"
    }
  }
}