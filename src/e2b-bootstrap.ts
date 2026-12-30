import kb from "../container/kb?raw";

export const E2B_BOOTSTRAP = `cat > /usr/local/bin/kb <<'KB_WRAPPER'
${kb}
KB_WRAPPER
chmod +x /usr/local/bin/kb
touch /run/kb-on-demand`;
