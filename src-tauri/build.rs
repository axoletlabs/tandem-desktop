fn main() {
    #[cfg(all(windows, target_env = "msvc"))]
    link_mpv();
    // A packaged debug build is also distributed as a desktop installer.
    // Let MSVC discard unreferenced code and merge identical functions, while
    // retaining debug symbols in the PDB and the console for local development.
    #[cfg(all(windows, target_env = "msvc"))]
    if std::env::var("DEP_TAURI_DEV").as_deref() == Ok("false") {
        println!("cargo:rustc-link-arg-bins=/INCREMENTAL:NO");
        println!("cargo:rustc-link-arg-bins=/OPT:REF,ICF");
    }
    tauri_build::build()
}

// Generate the Windows import library from libmpv's public client API. Delaying
// the import lets Tandem start and use its WebView player without the DLL.
#[cfg(all(windows, target_env = "msvc"))]
fn link_mpv() {
    use std::{env, fs, path::PathBuf};

    let target = env::var("TARGET").unwrap();
    let machine = match target.split('-').next() {
        Some("x86_64") => "X64",
        Some("aarch64") => "ARM64",
        Some("i686") => "X86",
        _ => panic!("Unsupported Windows architecture: {target}"),
    };
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let def = out.join("mpv.def");
    fs::write(&def, concat!(
        "LIBRARY libmpv-2.dll\nEXPORTS\n",
        "mpv_client_api_version\nmpv_create\nmpv_initialize\nmpv_terminate_destroy\n",
        "mpv_set_option\nmpv_set_property\nmpv_get_property\nmpv_command\n",
        "mpv_free\nmpv_error_string\nmpv_destroy\nmpv_client_name\nmpv_create_client\n",
        "mpv_get_time_ns\nmpv_get_time_us\nmpv_load_config_file\nmpv_wait_event\n",
        "mpv_observe_property\nmpv_unobserve_property\nmpv_request_event\n",
        "mpv_set_wakeup_callback\nmpv_stream_cb_add_ro\nmpv_request_log_messages\n",
        "mpv_set_property_async\nmpv_get_property_async\nmpv_command_async\n",
        "mpv_free_node_contents\nmpv_wakeup\nmpv_event_name\n",
        "mpv_render_context_create\nmpv_render_context_free\nmpv_render_context_get_info\n",
        "mpv_render_context_render\nmpv_render_context_report_swap\n",
        "mpv_render_context_set_parameter\nmpv_render_context_set_update_callback\nmpv_render_context_update\n",
    )).unwrap();
    let mut librarian = cc::windows_registry::find_tool(&target, "lib.exe")
        .expect("MSVC lib.exe is required")
        .to_command();
    let status = librarian
        .arg("/NOLOGO")
        .arg(format!("/MACHINE:{machine}"))
        .arg(format!("/DEF:{}", def.display()))
        .arg(format!("/OUT:{}", out.join("mpv.lib").display()))
        .status()
        .expect("Could not run MSVC lib.exe");
    assert!(status.success(), "Could not generate the libmpv import library");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=delayimp");
    println!("cargo:rustc-link-arg=/DELAYLOAD:libmpv-2.dll");
}
