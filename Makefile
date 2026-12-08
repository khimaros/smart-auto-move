NAME = smart-auto-move
UUID = $(NAME)@khimaros.com

build:
	mkdir -p build/
	gnome-extensions pack -f \
		--extra-source=metadata.json \
		--extra-source=extension.js \
		--extra-source=prefs.js \
		--extra-source=common.js \
		--extra-source=migrations.js \
		--extra-source=lib/ \
		--extra-source=prefs/ \
		--extra-source=ui/ \
		-o build/
	zip -d build/$(UUID).shell-extension.zip lib/dbus.js
.PHONY: build

clean:
	rm -rf ./build/ ./src/schemas/gschemas.compiled
.PHONY: clean

install: uninstall build
	gnome-extensions install -f build/$(UUID).shell-extension.zip
.PHONY: install

uninstall:
	rm -rf  $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
.PHONY: uninstall

schemas: schemas/gschemas.compiled
.PHONY: schemas

schemas/gschemas.compiled: schemas/*.gschema.xml
	glib-compile-schemas ./schemas/

test:
	gjs -m tests/matcher_test.js
	gjs -m tests/common_test.js
.PHONY: test

test-e2e:
	scripts/vm-test.sh start
	scripts/vm-test.sh install
	scripts/vm-test.sh logout
	scripts/vm-test.sh pytest
.PHONY: test-e2e

test-e2e-all:
	scripts/vm-test.sh pytest-all
.PHONY: test-e2e-all

precommit: schemas test build
	python3 -m py_compile tests/*.py
	bash -n scripts/vm-test.sh
	@python3 -c 'import pathlib, sys; files = [p for p in pathlib.Path(".").rglob("*") if p.is_file() and p.suffix in {".js", ".py", ".sh", ".xml", ".json", ".md"} and ".git" not in p.parts and "build" not in p.parts]; bad = [str(p) for p in files if not p.read_bytes().isascii()]; sys.exit("non-ascii in: " + ", ".join(bad)) if bad else print("ascii check ok")'
.PHONY: precommit

lint: build
	uvx shexli build/$(UUID).shell-extension.zip
.PHONY: lint

log:
	journalctl -f /usr/bin/gnome-shell /usr/bin/gjs
.PHONY: log

start: install
	MUTTER_DEBUG_DUMMY_MODE_SPECS=1600x900 dbus-run-session -- gnome-shell --nested --wayland
.PHONY: start

start-prefs: install
	gnome-extensions prefs $(UUID)
.PHONY: start-prefs
