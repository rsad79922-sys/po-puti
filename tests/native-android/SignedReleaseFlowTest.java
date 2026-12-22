package ru.poputi.app;

import static org.junit.Assert.*;
import android.content.pm.ApplicationInfo;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.json.JSONObject;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Actual non-debuggable APK UI against an isolated HTTPS backend and SMTP sink.
 * Production API origin remains configured; test APK alone redirects fetches. */
@RunWith(AndroidJUnit4.class)
public class SignedReleaseFlowTest {
    private static String evaluate(ActivityScenario<MainActivity> scenario,String script) throws Exception {
        CountDownLatch done=new CountDownLatch(1);AtomicReference<String> value=new AtomicReference<>("null");
        scenario.onActivity(activity->activity.getBridge().getWebView().evaluateJavascript(script,result->{value.set(result);done.countDown();}));
        assertTrue("WebView evaluation must finish",done.await(10,TimeUnit.SECONDS));return value.get();
    }
    private static void await(ActivityScenario<MainActivity> scenario,String expression,String message) throws Exception {
        long until=System.currentTimeMillis()+60000;
        while(System.currentTimeMillis()<until){if("true".equals(evaluate(scenario,expression)))return;Thread.sleep(150);}
        fail(message);
    }
    private static EditText input(View view,String hint){
        if(view instanceof EditText&&hint.equals(String.valueOf(((EditText)view).getHint())))return (EditText)view;
        if(view instanceof ViewGroup)for(int i=0;i<((ViewGroup)view).getChildCount();i++){EditText result=input(((ViewGroup)view).getChildAt(i),hint);if(result!=null)return result;}
        return null;
    }
    private static Button button(View view,String text){
        if(view instanceof Button&&text.contentEquals(((Button)view).getText()))return (Button)view;
        if(view instanceof ViewGroup)for(int i=0;i<((ViewGroup)view).getChildCount();i++){Button result=button(((ViewGroup)view).getChildAt(i),text);if(result!=null)return result;}
        return null;
    }
    private static void awaitNativeSearch(ActivityScenario<MainActivity> scenario) throws Exception {
        // JS sets nativeSearchVisible before the asynchronous bridge has attached
        // the Android view. Wait for the actual visible form, not just that flag.
        long until=System.currentTimeMillis()+45000;
        while(System.currentTimeMillis()<until){
            AtomicReference<Boolean> ready=new AtomicReference<>(false);
            scenario.onActivity(activity->{
                View root=activity.findViewById(android.R.id.content).findViewWithTag("po-puti-native-search");
                ready.set(root!=null&&root.isShown()&&input(root,"Откуда")!=null&&input(root,"Куда")!=null&&input(root,"Выберите дату")!=null&&button(root,"Найти поездку")!=null);
            });
            if(ready.get())return;
            Thread.sleep(100);
        }
        fail("Native search form must become visible and interactive");
    }
    @Test public void signedReleaseEmailConfirmationLoginRecoveryAndSearch() throws Exception {
        android.content.Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals(InstrumentationRegistry.getArguments().getString("expectedPackage","ru.poputi.app"),context.getPackageName());
        LauncherIconAssertions.assertOwnerBrand(context);
        boolean expectedDebug=Boolean.parseBoolean(InstrumentationRegistry.getArguments().getString("expectedDebug","false"));
        assertEquals("APK debug state must match the selected variant",expectedDebug,(context.getApplicationInfo().flags&ApplicationInfo.FLAG_DEBUGGABLE)!=0);
        int expected=Integer.parseInt(InstrumentationRegistry.getArguments().getString("expectedVersionCode","4"));
        assertEquals(expected,context.getPackageManager().getPackageInfo(context.getPackageName(),0).versionCode);
        String email="android_"+UUID.randomUUID().toString().replace("-","")+"@example.test";
        String password="android-isolated-password", nextPassword="android-isolated-updated";
        ActivityScenario<MainActivity> scenario=ActivityScenario.launch(MainActivity.class);
        try{
            final IsolatedApiBridge fixture=new IsolatedApiBridge();
            await(scenario,"!!document.getElementById('reg-username')","Packaged login must load");
            scenario.onActivity(activity->{activity.getBridge().getWebView().addJavascriptInterface(fixture,"__PoPutiIsolatedApi");activity.getBridge().getWebView().reload();});
            await(scenario,"!!document.getElementById('reg-username')&&typeof window.__PoPutiIsolatedApi==='object'","Test-only bridge must attach after reload");
            assertEquals("true",evaluate(scenario,IsolatedApiBridge.INSTALL));
            assertEquals("true",evaluate(scenario,"SERVER_BASE==='https://vputipoputka.ru'&&nativePlatform()&&!androidBrowserDownloadEligible()&&!document.querySelector('.android-download-banner')"));
            await(scenario,"emailAuthAvailable===true","Isolated email authentication must be ready");
            evaluate(scenario,"(()=>{navigate('/email-register');return true})()");
            await(scenario,"!!document.getElementById('email-auth-form')","Email signup form must render");
            evaluate(scenario,"(()=>{const f=document.getElementById('email-auth-form');f.elements.namedItem('email').value="+JSONObject.quote(email)+";f.elements.namedItem('name').value='Android test';f.elements.namedItem('phone').value='+79000000001';f.elements.namedItem('password').value="+JSONObject.quote(password)+";f.elements.namedItem('confirmPassword').value="+JSONObject.quote(password)+";f.elements.namedItem('terms').checked=true;f.requestSubmit();return true})()");
            await(scenario,"!!document.querySelector('#email-auth-form [name=code]')","Confirmation code form must render");
            evaluate(scenario,"(()=>{const f=document.getElementById('email-auth-form');f.elements.namedItem('code').value=window.__PoPutiIsolatedApi.mail("+JSONObject.quote(email)+");f.requestSubmit();return true})()");
            await(scenario,"!!document.getElementById('login-form')","Confirmed signup must require explicit login");
            evaluate(scenario,"(()=>{document.getElementById('reg-username').value="+JSONObject.quote(email)+";document.getElementById('reg-password').value="+JSONObject.quote(password)+";document.getElementById('login-form').requestSubmit();return true})()");
            await(scenario,"!!db.currentUserId&&!!accessToken","Native email login must succeed");
            evaluate(scenario,"(()=>{window.__originalUserId=db.currentUserId;clearRemoteSession();navigate('/email-reset');return true})()");
            await(scenario,"!!document.getElementById('email-auth-form')","Recovery form must render");
            evaluate(scenario,"(()=>{const f=document.getElementById('email-auth-form');f.elements.namedItem('email').value="+JSONObject.quote(email)+";f.requestSubmit();return true})()");
            await(scenario,"!!document.querySelector('#email-auth-form [name=code]')","Recovery code form must render");
            evaluate(scenario,"(()=>{const f=document.getElementById('email-auth-form');f.elements.namedItem('code').value=window.__PoPutiIsolatedApi.mail("+JSONObject.quote(email)+");f.elements.namedItem('password').value="+JSONObject.quote(nextPassword)+";f.elements.namedItem('confirmPassword').value="+JSONObject.quote(nextPassword)+";f.requestSubmit();return true})()");
            await(scenario,"!!document.getElementById('login-form')","Password recovery must finish");
            evaluate(scenario,"(()=>{document.getElementById('reg-username').value="+JSONObject.quote(email)+";document.getElementById('reg-password').value="+JSONObject.quote(nextPassword)+";document.getElementById('login-form').requestSubmit();return true})()");
            await(scenario,"!!db.currentUserId&&db.currentUserId===window.__originalUserId","Recovery must preserve the same account");
            await(scenario,"typeof nativeSearchVisible!=='undefined'&&nativeSearchVisible===true","Native Android search must open after login");
            awaitNativeSearch(scenario);
            evaluate(scenario,"(()=>{window.__releaseSearchSucceeded=false;const original=window.fetch;window.fetch=async function(input,options){const response=await original.call(this,input,options);const u=new URL(typeof input==='string'?input:input.url,location.href);if(u.pathname==='/api/search'&&u.searchParams.get('type')==='private'&&u.searchParams.get('from')==='Москва'&&u.searchParams.get('to')==='Тверь'){const data=await response.clone().json();window.__releaseSearchSucceeded=response.ok&&Array.isArray(data.private?.items);}return response};return true})()");
            String date=LocalDate.now().plusDays(2).toString();
            evaluate(scenario,"(()=>{db.search.date="+JSONObject.quote(date)+";featureState.filter='private';syncNativeSearch().then(()=>window.__fixtureSearchReady=true);return true})()");
            await(scenario,"window.__fixtureSearchReady===true","Native route state must synchronize");
            scenario.onActivity(activity->{
                View root=activity.findViewById(android.R.id.content).findViewWithTag("po-puti-native-search");
                assertNotNull("Native search layout must be present",root);
                EditText from=input(root,"Откуда"),to=input(root,"Куда"),when=input(root,"Выберите дату");Button find=button(root,"Найти поездку");
                assertNotNull(from);assertNotNull(to);assertNotNull(when);assertNotNull(find);
                assertFalse("Display date must not expose ISO separators",when.getText().toString().contains("-"));
                from.setText("Москва");to.setText("Тверь");assertTrue(find.performClick());
            });
            await(scenario,"window.__releaseSearchSucceeded===true&&db.search.from==='Москва'&&db.search.to==='Тверь'&&Array.isArray(featureState.private)","Native search must receive authenticated isolated-backend results");
            assertEquals("true",evaluate(scenario,"!serverError&&!!accessToken&&nativeSearchVisible===true"));
        }finally{
            try{evaluate(scenario,"(()=>{clearRemoteSession();navigate('/login');return true})()");}
            finally{scenario.onActivity(activity->activity.getBridge().getWebView().removeJavascriptInterface("__PoPutiIsolatedApi"));scenario.close();}
        }
    }
}
