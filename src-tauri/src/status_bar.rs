use serde::Serialize;

/// 安全区边距（单位：WebView CSS px / dp），供 toast 等元素避让摄像头开孔、刘海与可见状态栏。
#[derive(Serialize, Clone, Copy, Debug, Default)]
pub struct SafeAreaInsets {
    pub top: f64,
    pub left: f64,
    pub right: f64,
    pub bottom: f64,
}

#[cfg(target_os = "android")]
mod imp {
    use super::SafeAreaInsets;
    use jni::JNIEnv;
    use jni::objects::{JObject, JValue};
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::{AppHandle, Manager};

    fn run_on_android<T, F>(app: &AppHandle, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> Result<T, String> + Send + 'static,
    {
        let win = app.get_webview_window("main").ok_or("主窗口不存在")?;
        let (tx, rx) = mpsc::channel();
        win.with_webview(move |webview| {
            webview.jni_handle().exec(move |env, activity, _webview| {
                let _ = tx.send(f(env, activity));
            });
        })
        .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(4))
            .map_err(|e| format!("Android 主线程响应超时/失败: {e}"))?
    }

    fn call_obj<'local>(
        env: &mut JNIEnv<'local>,
        obj: &JObject<'_>,
        name: &str,
        sig: &str,
    ) -> Result<JObject<'local>, String> {
        env.call_method(obj, name, sig, &[])
            .map_err(|e| e.to_string())?
            .l()
            .map_err(|e| e.to_string())
    }

    fn call_int(
        env: &mut JNIEnv<'_>,
        obj: &JObject<'_>,
        name: &str,
        sig: &str,
        args: &[JValue<'_, '_>],
    ) -> Result<i32, String> {
        env.call_method(obj, name, sig, args)
            .map_err(|e| e.to_string())?
            .i()
            .map_err(|e| e.to_string())
    }

    fn field_int(env: &mut JNIEnv<'_>, obj: &JObject<'_>, name: &str) -> Result<i32, String> {
        env.get_field(obj, name, "I")
            .map_err(|e| e.to_string())?
            .i()
            .map_err(|e| e.to_string())
    }

    fn static_int(env: &mut JNIEnv<'_>, class: &str, name: &str) -> Result<i32, String> {
        env.call_static_method(class, name, "()I", &[])
            .map_err(|e| e.to_string())?
            .i()
            .map_err(|e| e.to_string())
    }

    fn status_bar_types(env: &mut JNIEnv<'_>) -> Result<(i32, i32), String> {
        let status = static_int(env, "android/view/WindowInsets$Type", "statusBars")?;
        let nav = static_int(env, "android/view/WindowInsets$Type", "navigationBars")?;
        Ok((status, nav))
    }

    fn apply_status_bar(
        env: &mut JNIEnv<'_>,
        activity: &JObject<'_>,
        hidden: bool,
        sdk: i32,
    ) -> Result<(), String> {
        let window = call_obj(env, activity, "getWindow", "()Landroid/view/Window;")?;
        if sdk >= 30 {
            let controller = call_obj(
                env,
                &window,
                "getInsetsController",
                "()Landroid/view/WindowInsetsController;",
            )?;
            if !controller.is_null() {
                let (status_type, _) = status_bar_types(env)?;
                if hidden {
                    // BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE = 2：滑动边缘短暂唤出，随后自动收回
                    env.call_method(
                        &controller,
                        "setSystemBarsBehavior",
                        "(I)V",
                        &[JValue::Int(2)],
                    )
                    .map_err(|e| e.to_string())?;
                    env.call_method(&controller, "hide", "(I)V", &[JValue::Int(status_type)])
                        .map_err(|e| e.to_string())?;
                } else {
                    env.call_method(&controller, "show", "(I)V", &[JValue::Int(status_type)])
                        .map_err(|e| e.to_string())?;
                }
                return Ok(());
            }
        }
        // API 24–29 回退：decorView systemUiVisibility
        let decor = call_obj(env, &window, "getDecorView", "()Landroid/view/View;")?;
        let flags = call_int(env, &decor, "getSystemUiVisibility", "()I", &[])?;
        const FULLSCREEN: i32 = 0x4;
        const IMMERSIVE_STICKY: i32 = 0x1000;
        const LAYOUT_FULLSCREEN: i32 = 0x400;
        let next = if hidden {
            flags | FULLSCREEN | IMMERSIVE_STICKY | LAYOUT_FULLSCREEN
        } else {
            flags & !FULLSCREEN & !IMMERSIVE_STICKY
        };
        env.call_method(
            &decor,
            "setSystemUiVisibility",
            "(I)V",
            &[JValue::Int(next)],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn query_safe_area(
        env: &mut JNIEnv<'_>,
        activity: &JObject<'_>,
        sdk: i32,
    ) -> Result<SafeAreaInsets, String> {
        let res = call_obj(
            env,
            activity,
            "getResources",
            "()Landroid/content/res/Resources;",
        )?;
        let dm = call_obj(
            env,
            &res,
            "getDisplayMetrics",
            "()Landroid/util/DisplayMetrics;",
        )?;
        let density = env
            .get_field(&dm, "density", "F")
            .map_err(|e| e.to_string())?
            .f()
            .map_err(|e| e.to_string())?;
        let d = if density > 0.0 {
            f64::from(density)
        } else {
            1.0
        };
        let width_px = f64::from(field_int(env, &dm, "widthPixels")?);

        let window = call_obj(env, activity, "getWindow", "()Landroid/view/Window;")?;
        let decor = call_obj(env, &window, "getDecorView", "()Landroid/view/View;")?;
        let insets = call_obj(
            env,
            &decor,
            "getRootWindowInsets",
            "()Landroid/view/WindowInsets;",
        )?;
        if insets.is_null() {
            return Ok(SafeAreaInsets::default());
        }

        let mut top = 0.0_f64;
        let mut left = 0.0_f64;
        let mut right = 0.0_f64;
        let mut bottom = 0.0_f64;

        // 1. 摄像头开孔/刘海：safeInset + boundingRects 物理边缘双保险（沉浸式隐藏状态栏后 safeInset 可能偏小）
        if sdk >= 28 {
            let cutout = call_obj(
                env,
                &insets,
                "getDisplayCutout",
                "()Landroid/view/DisplayCutout;",
            )?;
            if !cutout.is_null() {
                top = top.max(f64::from(call_int(
                    env,
                    &cutout,
                    "getSafeInsetTop",
                    "()I",
                    &[],
                )?));
                left = left.max(f64::from(call_int(
                    env,
                    &cutout,
                    "getSafeInsetLeft",
                    "()I",
                    &[],
                )?));
                right = right.max(f64::from(call_int(
                    env,
                    &cutout,
                    "getSafeInsetRight",
                    "()I",
                    &[],
                )?));
                bottom = bottom.max(f64::from(call_int(
                    env,
                    &cutout,
                    "getSafeInsetBottom",
                    "()I",
                    &[],
                )?));

                let list = call_obj(env, &cutout, "getBoundingRects", "()Ljava/util/List;")?;
                if !list.is_null() {
                    let n = call_int(env, &list, "size", "()I", &[])?;
                    for i in 0..n {
                        let r = env
                            .call_method(&list, "get", "(I)Ljava/lang/Object;", &[JValue::Int(i)])
                            .map_err(|e| e.to_string())?
                            .l()
                            .map_err(|e| e.to_string())?;
                        if r.is_null() {
                            continue;
                        }
                        let r_top = field_int(env, &r, "top")?;
                        let r_bottom = field_int(env, &r, "bottom")?;
                        let r_left = field_int(env, &r, "left")?;
                        let r_right = field_int(env, &r, "right")?;
                        if r_top <= 0 {
                            top = top.max(f64::from(r_bottom));
                        }
                        if r_left <= 0 {
                            left = left.max(f64::from(r_right));
                        }
                        if f64::from(r_right) >= width_px - 1.0 {
                            right = right.max(width_px - f64::from(r_left));
                        }
                    }
                }
            }
        }

        // 2. 当前可见的系统状态栏/导航栏也一并避让（未隐藏状态栏时 toast 落到状态栏下方）
        if sdk >= 30 {
            let (status_type, nav_type) = status_bar_types(env)?;
            let status_visible = env
                .call_method(&insets, "isVisible", "(I)Z", &[JValue::Int(status_type)])
                .map_err(|e| e.to_string())?
                .z()
                .map_err(|e| e.to_string())?;
            if status_visible {
                let bar = call_insets_for_type(env, &insets, status_type)?;
                if !bar.is_null() {
                    top = top.max(f64::from(field_int(env, &bar, "top")?));
                    left = left.max(f64::from(field_int(env, &bar, "left")?));
                    right = right.max(f64::from(field_int(env, &bar, "right")?));
                }
            }
            let nav_visible = env
                .call_method(&insets, "isVisible", "(I)Z", &[JValue::Int(nav_type)])
                .map_err(|e| e.to_string())?
                .z()
                .map_err(|e| e.to_string())?;
            if nav_visible {
                let bar = call_insets_for_type(env, &insets, nav_type)?;
                if !bar.is_null() {
                    bottom = bottom.max(f64::from(field_int(env, &bar, "bottom")?));
                    left = left.max(f64::from(field_int(env, &bar, "left")?));
                    right = right.max(f64::from(field_int(env, &bar, "right")?));
                }
            }
        }

        Ok(SafeAreaInsets {
            top: top / d,
            left: left / d,
            right: right / d,
            bottom: bottom / d,
        })
    }

    fn call_insets_for_type<'local>(
        env: &mut JNIEnv<'local>,
        insets: &JObject<'_>,
        ty: i32,
    ) -> Result<JObject<'local>, String> {
        env.call_method(
            insets,
            "getInsets",
            "(I)Landroid/graphics/Insets;",
            &[JValue::Int(ty)],
        )
        .map_err(|e| e.to_string())?
        .l()
        .map_err(|e| e.to_string())
    }

    pub fn set_hidden(app: &AppHandle, hidden: bool) -> Result<(), String> {
        run_on_android(app, move |env, activity| {
            let sdk = env
                .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")
                .map_err(|e| e.to_string())?
                .i()
                .map_err(|e| e.to_string())?;
            apply_status_bar(env, activity, hidden, sdk)
        })
    }

    pub fn safe_area(app: &AppHandle) -> Result<SafeAreaInsets, String> {
        run_on_android(app, |env, activity| {
            let sdk = env
                .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")
                .map_err(|e| e.to_string())?
                .i()
                .map_err(|e| e.to_string())?;
            query_safe_area(env, activity, sdk)
        })
    }
}

#[tauri::command]
pub async fn set_status_bar_hidden(app: tauri::AppHandle, hidden: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || imp::set_hidden(&app, hidden))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, hidden);
        Ok(())
    }
}

#[tauri::command]
pub async fn get_safe_area_insets(app: tauri::AppHandle) -> Result<SafeAreaInsets, String> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || imp::safe_area(&app))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(SafeAreaInsets::default())
    }
}
