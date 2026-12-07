#!/bin/bash
# incus VM test runner for smart-auto-move extension
# supports multiple GNOME versions (49, 50, 51) via fedora cloud VMs

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WC_DIR="$(cd "$REPO_DIR/../window-control" 2>/dev/null && pwd || true)"

EXTENSION_UUID="smart-auto-move@khimaros.com"
WC_EXTENSION_UUID="window-control@khimaros.com"
VM_EXT_PATH="/srv/smart-auto-move/build/${EXTENSION_UUID}.shell-extension.zip"
VM_WC_EXT_PATH="/srv/window-control/build/${WC_EXTENSION_UUID}.shell-extension.zip"
VM_WINDOWBOT="/srv/window-control/windowbot.py"
VM_TESTS_PATH="/srv/smart-auto-move/tests"

VM_USER="${VM_USER:-tester}"
VM_UID="${VM_UID:-1000}"
VM_GID="${VM_GID:-1000}"
VM_CPUS="${VM_CPUS:-4}"
VM_MEMORY="${VM_MEMORY:-4GiB}"
VM_DISK_SIZE="${VM_DISK_SIZE:-20GiB}"

GNOME_VERSION="${GNOME_VERSION:-50}"
GNOME_VERSION_EXPLICIT=0
VM_NAME="${VM_NAME:-}"

# parse optional leading --gnome <ver> flag
if [ "${1:-}" = "--gnome" ] && [ -n "${2:-}" ]; then
    GNOME_VERSION="$2"
    GNOME_VERSION_EXPLICIT=1
    shift 2
fi

resolve_vm_name() {
    local ver="${1:-$GNOME_VERSION}"
    if [ -n "$VM_NAME" ]; then
        echo "$VM_NAME"
    else
        echo "sam-gnome-${ver}"
    fi
}

image_for_gnome() {
    case "$1" in
        49) echo "images:fedora/43" ;;
        50) echo "images:fedora/44" ;;
        51) echo "images:fedora/45" ;;
        *)
            echo "error: unsupported GNOME version '$1' (supported: 49, 50, 51)" >&2
            return 1
            ;;
    esac
}

vm_exists() {
    incus info "$1" >/dev/null 2>&1
}

vm_state() {
    incus list "^${1}$" --format csv -c s 2>/dev/null || true
}

check_vm() {
    local name
    name="$(resolve_vm_name)"
    local state
    state="$(vm_state "$name")"
    if [ "$state" != "RUNNING" ]; then
        echo "error: VM '$name' is not running (state: ${state:-missing})" >&2
        return 1
    fi
    echo "VM '$name' is running"
}

vm_exec_root() {
    local name
    name="$(resolve_vm_name)"
    incus exec "$name" -- "$@"
}

vm_shell() {
    vm_exec_root /bin/bash -c "$1"
}

vm_user_shell() {
    local name
    name="$(resolve_vm_name)"
    incus exec "$name" \
        --user "$VM_UID" --group "$VM_GID" \
        --env "HOME=/home/$VM_USER" \
        --env "USER=$VM_USER" \
        --env "XDG_RUNTIME_DIR=/run/user/$VM_UID" \
        --env "WAYLAND_DISPLAY=wayland-0" \
        --env "DISPLAY=:0" \
        --env "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$VM_UID/bus" \
        -- /bin/bash -c "$1"
}

wait_for_agent() {
    local name="$1"
    local timeout="${2:-60}"
    local elapsed=0
    while [ "$elapsed" -lt "$timeout" ]; do
        if incus exec "$name" -- true >/dev/null 2>&1; then
            return 0
        fi
        sleep 1
        elapsed=$((elapsed + 1))
    done
    echo "error: incus agent in '$name' did not respond within ${timeout}s" >&2
    return 1
}

wait_for_gnome() {
    local name="$1"
    local timeout="${2:-60}"
    local elapsed=0
    while [ "$elapsed" -lt "$timeout" ]; do
        if incus exec "$name" -- pgrep -u "$VM_USER" -x gnome-shell >/dev/null 2>&1; then
            if incus exec "$name" -- test -S "/run/user/$VM_UID/bus" -a -S "/run/user/$VM_UID/wayland-0" 2>/dev/null; then
                sleep 2
                return 0
            fi
        fi
        sleep 1
        elapsed=$((elapsed + 1))
    done
    echo "error: GNOME session in '$name' not ready within ${timeout}s" >&2
    return 1
}

ensure_vm() {
    local name
    name="$(resolve_vm_name)"
    if ! vm_exists "$name"; then
        echo "error: VM '$name' does not exist; run '$0 --gnome $GNOME_VERSION provision' first" >&2
        return 1
    fi
    local state
    state="$(vm_state "$name")"
    if [ "$state" != "RUNNING" ]; then
        echo "starting VM '$name'..."
        incus start "$name"
        wait_for_agent "$name"
        wait_for_gnome "$name"
    fi
}

stop_vm() {
    local name
    name="$(resolve_vm_name)"
    local state
    state="$(vm_state "$name")"
    if [ "$state" != "RUNNING" ]; then
        echo "VM '$name' is not running (state: ${state:-missing})"
        return 0
    fi
    echo "stopping VM '$name'..."
    incus stop "$name" --timeout 30 || incus stop "$name" --force
}

reboot_vm() {
    local name
    name="$(resolve_vm_name)"
    echo "rebooting VM '$name'..."
    incus restart "$name" --timeout 30 || incus restart "$name" --force
    wait_for_agent "$name"
    wait_for_gnome "$name"
    echo "GNOME session ready in '$name'"
}

logout_session() {
    local name
    name="$(resolve_vm_name)"
    echo "restarting GDM session in '$name'..."
    incus exec "$name" -- systemctl restart gdm
    wait_for_gnome "$name"
    echo "GNOME session ready in '$name'"
}

build_extension() {
    echo "building smart-auto-move extension..."
    make -C "$REPO_DIR" clean build
}

install_window_control() {
    echo "installing window-control extension..."
    if [ -n "$WC_DIR" ] && [ -d "$WC_DIR" ]; then
        make -C "$WC_DIR" clean build >/dev/null 2>&1 || true
    fi
    vm_user_shell "gnome-extensions disable $WC_EXTENSION_UUID 2>/dev/null || true"
    vm_user_shell "gnome-extensions install --force $VM_WC_EXT_PATH"
    vm_user_shell "gnome-extensions enable $WC_EXTENSION_UUID 2>/dev/null || true"
}

install_extension() {
    echo "installing smart-auto-move extension..."
    vm_user_shell "gnome-extensions disable $EXTENSION_UUID 2>/dev/null || true"
    vm_user_shell "gnome-extensions install --force $VM_EXT_PATH"
    vm_user_shell "gnome-extensions enable $EXTENSION_UUID 2>/dev/null || true"
}

install_all() {
    build_extension
    install_extension
    install_window_control
}

uninstall_extension() {
    echo "uninstalling smart-auto-move extension..."
    vm_user_shell "gnome-extensions disable $EXTENSION_UUID 2>/dev/null || true"
    vm_user_shell "gnome-extensions uninstall $EXTENSION_UUID 2>/dev/null || true"
}

refresh_extension() {
    local dest="/home/$VM_USER/.local/share/gnome-shell/extensions/$EXTENSION_UUID"
    echo "refreshing installed extension files from /srv/smart-auto-move..."
    vm_user_shell "mkdir -p '$dest/lib' '$dest/ui' '$dest/schemas'"
    vm_user_shell "cp -a /srv/smart-auto-move/extension.js /srv/smart-auto-move/common.js /srv/smart-auto-move/prefs.js /srv/smart-auto-move/migrations.js /srv/smart-auto-move/metadata.json '$dest/'"
    vm_user_shell "cp -a /srv/smart-auto-move/lib/* '$dest/lib/'"
    vm_user_shell "cp -a /srv/smart-auto-move/ui/* '$dest/ui/'"
    vm_user_shell "cp -a /srv/smart-auto-move/schemas/* '$dest/schemas/'"
}

provision_one() {
    local ver="$1"
    local name="sam-gnome-${ver}"
    local img
    img="$(image_for_gnome "$ver")"

    if [ -z "$WC_DIR" ] || [ ! -d "$WC_DIR" ]; then
        echo "error: sibling window-control repo not found at $REPO_DIR/../window-control" >&2
        return 1
    fi

    if ! vm_exists "$name"; then
        echo "initializing VM '$name' from $img..."
        incus init "$img" "$name" --vm \
            -c "limits.cpu=$VM_CPUS" \
            -c "limits.memory=$VM_MEMORY" \
            -d "root,size=$VM_DISK_SIZE" \
            -c security.secureboot=false
    fi

    if ! incus config device show "$name" | grep -q "^sam-repo:"; then
        incus config device add "$name" sam-repo disk source="$REPO_DIR" path=/srv/smart-auto-move readonly=true
    fi
    if ! incus config device show "$name" | grep -q "^wc-repo:"; then
        incus config device add "$name" wc-repo disk source="$WC_DIR" path=/srv/window-control readonly=true
    fi

    incus config set "$name" raw.qemu.conf='[device "qemu_gpu"]
max_outputs = "3"'

    if [ "$(vm_state "$name")" != "RUNNING" ]; then
        incus start "$name"
    fi
    wait_for_agent "$name" 90

    echo "provisioning GNOME $ver environment in '$name'..."
    incus exec "$name" -- /bin/bash -euxc "
dnf install -y --setopt=install_weak_deps=False \
  gnome-shell gnome-session gnome-settings-daemon gdm mutter \
  gnome-calculator nautilus dconf glib2 mesa-dri-drivers \
  xorg-x11-server-Xwayland gtk4 libadwaita \
  python3-pytest python3-gobject \
  abattis-cantarell-fonts default-fonts-core-sans \
  adwaita-icon-theme gsettings-desktop-schemas \
  dbus-daemon systemd-udev procps-ng

if ! id $VM_USER >/dev/null 2>&1; then
  useradd -m -u $VM_UID -s /bin/bash $VM_USER
  passwd -d $VM_USER
fi

mkdir -p /etc/gdm
cat > /etc/gdm/custom.conf <<EOF
[daemon]
AutomaticLoginEnable=True
AutomaticLogin=$VM_USER
EOF

mkdir -p /home/$VM_USER/.config /etc/dconf/profile /etc/dconf/db/local.d
echo 'yes' > /home/$VM_USER/.config/gnome-initial-setup-done
chown -R $VM_USER:$VM_USER /home/$VM_USER/.config

cat > /etc/dconf/profile/user <<EOF
user-db:user
system-db:local
EOF

cat > /etc/dconf/db/local.d/00-test-defaults <<EOF
[org/gnome/desktop/session]
idle-delay=uint32 0

[org/gnome/desktop/screensaver]
lock-enabled=false
idle-activation-enabled=false

[org/gnome/mutter]
dynamic-workspaces=false

[org/gnome/desktop/wm/preferences]
num-workspaces=4

[org/gnome/shell]
welcome-dialog-last-shown-version='99.0'
disable-extension-version-validation=true
EOF
dconf update

cat > /etc/systemd/system/virtual-monitors.service <<'EOF'
[Unit]
Description=Enable virtual DRM outputs before GDM
Before=display-manager.service gdm.service
After=systemd-udev-settle.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'for f in /sys/class/drm/card*-Virtual-*/status; do [ -e \"\$f\" ] && echo on > \"\$f\"; done'

[Install]
WantedBy=graphical.target
EOF
systemctl enable virtual-monitors.service

grep -q extensions.gnome.org /etc/hosts || echo '127.0.0.1 extensions.gnome.org' >> /etc/hosts

systemctl set-default graphical.target
systemctl enable gdm.service
dnf clean all
"

    echo "starting graphical session in '$name'..."
    incus restart "$name" --timeout 30 || incus restart "$name" --force
    wait_for_agent "$name"
    wait_for_gnome "$name"

    GNOME_VERSION="$ver" VM_NAME="$name" install_all
    GNOME_VERSION="$ver" VM_NAME="$name" logout_session
    GNOME_VERSION="$ver" VM_NAME="$name" vm_user_shell "gnome-extensions enable $WC_EXTENSION_UUID || true"
    GNOME_VERSION="$ver" VM_NAME="$name" vm_user_shell "gnome-extensions enable $EXTENSION_UUID || true"
    sleep 2
    GNOME_VERSION="$ver" VM_NAME="$name" run_preflight
}

run_preflight() {
    echo "running environment preflight in '$(resolve_vm_name)'..."
    vm_user_shell "cd $VM_TESTS_PATH && python3 -c 'import sys; from vmtest import run_preflight; sys.exit(run_preflight())'"
}

run_pytest() {
    local test_filter="${1:-}"
    local pytest_args="-v -s --tb=short -p no:cacheprovider"
    local test_target="."

    if [ -n "$test_filter" ]; then
        if [[ "$test_filter" == *.py* ]]; then
            test_target="$test_filter"
        else
            pytest_args="$pytest_args -k $test_filter"
        fi
    fi

    chmod -R a+rX "$REPO_DIR/tests" 2>/dev/null || true
    echo "running pytest in '$(resolve_vm_name)' (filter: ${test_filter:-all})..."
    vm_user_shell "cd $VM_TESTS_PATH && python3 -m pytest $pytest_args $test_target"
}

run_pytest_all() {
    local test_filter="${1:-}"
    local versions=(49 50 51)
    local ran=0
    for ver in "${versions[@]}"; do
        local name="sam-gnome-${ver}"
        if ! vm_exists "$name"; then
            echo "skipping GNOME $ver (VM '$name' not provisioned)"
            continue
        fi
        ran=$((ran + 1))
        echo "=== testing GNOME $ver ($name) ==="
        GNOME_VERSION="$ver" VM_NAME="$name" ensure_vm
        GNOME_VERSION="$ver" VM_NAME="$name" install_all
        GNOME_VERSION="$ver" VM_NAME="$name" logout_session
        GNOME_VERSION="$ver" VM_NAME="$name" run_pytest "$test_filter"
        GNOME_VERSION="$ver" VM_NAME="$name" stop_vm
    done
    if [ "$ran" -eq 0 ]; then
        echo "error: no sam-gnome-* VMs provisioned" >&2
        return 1
    fi
}

show_logs() {
    local since="${1:-5 minutes ago}"
    vm_user_shell "journalctl --user -b --no-pager --since '$since' | grep -iE 'gnome-shell|gjs' || true"
}

attach_vm() {
    local target=""
    if [ -n "$VM_NAME" ] || [ "$GNOME_VERSION_EXPLICIT" -eq 1 ]; then
        target="$(resolve_vm_name)"
        local state
        state="$(vm_state "$target")"
        if [ "$state" != "RUNNING" ]; then
            echo "no running VM to attach to ('$target' is ${state:-missing})" >&2
            return 1
        fi
    else
        # auto-detect a currently running sam-gnome-* VM
        target="$(incus list "^sam-gnome-" status=running --format csv -c n 2>/dev/null | head -n 1 || true)"
        if [ -z "$target" ]; then
            echo "no running sam-gnome-* VM to attach to" >&2
            return 1
        fi
    fi
    echo "attaching to running VM '$target'..."
    incus console "$target" --type=vga
}

list_vms() {
    incus list "^sam-gnome-" -c ns4t --format table
}

case "${1:-help}" in
    list)
        list_vms
        ;;
    provision)
        target="${2:-$GNOME_VERSION}"
        if [ "$target" = "all" ]; then
            for v in 49 50 51; do
                provision_one "$v"
                GNOME_VERSION="$v" VM_NAME="sam-gnome-${v}" stop_vm
            done
        else
            provision_one "$target"
        fi
        ;;
    destroy)
        name="$(resolve_vm_name)"
        incus delete "$name" --force
        ;;
    check)
        check_vm
        ;;
    start)
        ensure_vm
        ;;
    stop)
        stop_vm
        ;;
    reboot)
        reboot_vm
        ;;
    logout)
        check_vm
        logout_session
        ;;
    build)
        build_extension
        ;;
    install|install-all)
        ensure_vm
        install_all
        ;;
    install-wc)
        ensure_vm
        install_window_control
        ;;
    uninstall)
        ensure_vm
        uninstall_extension
        ;;
    refresh)
        ensure_vm
        refresh_extension
        ;;
    preflight)
        ensure_vm
        run_preflight
        ;;
    pytest)
        ensure_vm
        run_pytest "${2:-}"
        ;;
    pytest-all)
        run_pytest_all "${2:-}"
        ;;
    full)
        ensure_vm
        install_all
        logout_session
        run_pytest "${2:-}"
        ;;
    logs)
        check_vm
        show_logs "${2:-5 minutes ago}"
        ;;
    shell)
        shift
        ensure_vm
        vm_shell "$*"
        ;;
    user-shell)
        shift
        ensure_vm
        vm_user_shell "$*"
        ;;
    clear-state)
        ensure_vm
        vm_user_shell "dconf reset /org/gnome/shell/extensions/smart-auto-move/saved-windows"
        ;;
    wc-list)
        ensure_vm
        vm_user_shell "gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Extensions/WindowControl --method org.gnome.Shell.Extensions.WindowControl.List"
        ;;
    wc-details)
        ensure_vm
        vm_user_shell "/srv/window-control/wcc dump"
        ;;
    list-monitors)
        ensure_vm
        vm_user_shell "gdctl show"
        ;;
    attach|watch)
        attach_vm
        ;;
    *)
        echo "usage: $0 [--gnome 49|50|51] <command> [args]"
        echo ""
        echo "vm lifecycle:"
        echo "  list                   - list provisioned sam-gnome-* VMs"
        echo "  provision [49|50|51|all] - create and provision Incus VM(s)"
        echo "  start | stop | reboot  - manage VM power state"
        echo "  logout                 - restart GDM session (fast extension reload)"
        echo "  attach | watch         - attach graphical console to an already-running VM"
        echo "  destroy                - delete VM"
        echo ""
        echo "extension and testing:"
        echo "  build | install | uninstall | refresh"
        echo "  preflight              - fast environment health check"
        echo "  pytest [filter]        - run pytest suite in VM"
        echo "  pytest-all [filter]    - run pytest across all provisioned GNOME VMs"
        echo "  full [filter]          - build, install, reload GDM, run pytest"
        echo "  logs [since]           - show GNOME Shell user journal"
        echo "  shell <cmd>            - run command as root in VM"
        echo "  user-shell <cmd>       - run command as GNOME session user in VM"
        echo "  clear-state | wc-list | wc-details | list-monitors"
        ;;
esac
