fn main() {
    // MinGW ld 默认导出所有全局符号，Tauri 的符号量会让导出序号超过 65535，
    // 交叉编译 Windows GNU 目标时需关闭自动导出。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        println!("cargo:rustc-link-arg=-Wl,--exclude-all-symbols");
    }

    tauri_build::build()
}
