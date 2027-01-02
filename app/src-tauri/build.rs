fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/file_ops/trash.m");
        cc::Build::new()
            .file("src/file_ops/trash.m")
            .flag("-fobjc-arc")
            .compile("lumen_trash");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    tauri_build::build()
}
