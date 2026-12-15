/* Test stand-in for Cockpit's cockpit.js. Pages run against canned replies only:
   window.stubSpawn(argv, input) may return a string for cockpit.spawn. */
(function () {
    const listeners = {};
    const emit = (name, ...args) => (listeners[name] || []).forEach(fn => fn(...args));
    window.addEventListener("hashchange", () => emit("locationchanged"));
    function spawn(argv, options) {
        let input = "", streamer = null, rejectWith;
        const promise = new Promise((resolve, reject) => {
            rejectWith = reject;
            setTimeout(() => {
                let out;
                try { out = window.stubSpawn ? window.stubSpawn(Array.from(argv), input, options || {}) : "" }
                catch (e) { reject({ message: e.message, exit_status: 1 }); return }
                if (out && typeof out === "object" && out.fail) { reject({ message: out.fail, exit_status: out.status || 1 }); return }
                out = out === undefined || out === null ? "" : String(out);
                if (streamer) { streamer(out); resolve("") } else resolve(out);
            }, 5);
        });
        promise.input = (data, more) => { input += data || ""; return promise };
        promise.stream = fn => { streamer = fn; return promise };
        promise.close = problem => rejectWith({ problem: problem || "terminated" });
        return promise;
    }
    const files = window.stubFiles || {};
    window.cockpit = {
        spawn,
        script: (text, args, options) => spawn(["sh", "-c", text, ...(args || [])], options),
        file(path) {
            return {
                read: () => Promise.resolve(files[path] ?? null),
                replace: value => { files[path] = value; return Promise.resolve("tag") },
                modify: fn => { files[path] = fn(files[path] ?? null); return Promise.resolve(files[path]) },
                watch() { return { remove() {} } },
                close() {},
            };
        },
        dbus: () => ({ proxy: () => ({ Current: window.limitedAccess ? "none" : "root", wait(fn) { setTimeout(fn, 1) }, addEventListener() {} }), close() {} }),
        user: () => Promise.resolve({ name: "tester", home: "/home/tester" }),
        location: {
            get path() { return window.location.hash.replace(/^#\/?/, "").split("/").filter(Boolean) },
            go(path) { window.location.hash = "/" + (Array.isArray(path) ? path.join("/") : String(path).replace(/^\//, "")) },
            replace(path) { this.go(path) },
            options: {},
        },
        jump(path) { window.jumped = path; },
        hidden: false,
        transport: { wait(fn) { fn() }, host: "localhost", csrf_token: "test", uri: p => `/cockpit/${p}` },
        addEventListener(name, fn) { (listeners[name] = listeners[name] || []).push(fn) },
        removeEventListener() {},
        format_bytes: n => `${n} B`,
        gettext: s => s,
    };
})();
