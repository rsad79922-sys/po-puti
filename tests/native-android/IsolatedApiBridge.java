package ru.poputi.app;

import android.webkit.JavascriptInterface;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

/** Test APK only. Real isolated backend behind a test-only HTTPS trust anchor.
 * Does not modify the target's TLS trust or create production users. */
public final class IsolatedApiBridge {
 private final javax.net.ssl.SSLSocketFactory factory;
 public IsolatedApiBridge()throws Exception{
  KeyStore store=KeyStore.getInstance(KeyStore.getDefaultType());store.load(null,null);
  try(java.io.InputStream input=InstrumentationRegistry.getInstrumentation().getContext().getAssets().open("fixture-ca.pem")){
   store.setCertificateEntry("fixture",CertificateFactory.getInstance("X.509").generateCertificate(input));
  }
  TrustManagerFactory managers=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());managers.init(store);
  SSLContext tls=SSLContext.getInstance("TLS");tls.init(null,managers.getTrustManagers(),null);factory=tls.getSocketFactory();
 }
 @JavascriptInterface public String request(String path,String method,String body,String authorization){
  try{
   if(!path.startsWith("/api/")&&!path.matches("/__test/mail\\?email=[A-Za-z0-9._%+-]{1,400}"))throw new IllegalArgumentException();
   HttpsURLConnection c=(HttpsURLConnection)new URL("https://127.0.0.1:19088"+path).openConnection();
   c.setSSLSocketFactory(factory);c.setInstanceFollowRedirects(false);c.setConnectTimeout(15000);c.setReadTimeout(20000);
   c.setRequestMethod(method);c.setRequestProperty("Content-Type","application/json");
   if(authorization!=null&&!authorization.isEmpty())c.setRequestProperty("Authorization",authorization);
   if(!method.equals("GET")&&!method.equals("HEAD")){c.setDoOutput(true);try(java.io.OutputStream out=c.getOutputStream()){out.write(body.getBytes(StandardCharsets.UTF_8));}}
   try{
    int status=c.getResponseCode();java.io.InputStream input=status>=400?c.getErrorStream():c.getInputStream();
    java.io.ByteArrayOutputStream bytes=new java.io.ByteArrayOutputStream();
    if(input!=null)try(input){byte[] chunk=new byte[4096];int n;while((n=input.read(chunk))!=-1){if(bytes.size()+n>2097152)throw new IllegalStateException();bytes.write(chunk,0,n);}}
    return new JSONObject().put("status",status).put("body",bytes.toString("UTF-8")).toString();
   }finally{c.disconnect();}
  }catch(Exception e){return "{\"status\":503,\"body\":\"{}\"}";}
 }
 @JavascriptInterface public String mail(String email)throws Exception{
  JSONObject response=new JSONObject(request("/__test/mail?email="+java.net.URLEncoder.encode(email,"UTF-8"),"GET","",""));
  if(response.getInt("status")!=200)throw new IllegalStateException("No isolated email code");
  return new JSONObject(response.getString("body")).getString("code");
 }
 public static final String INSTALL="(()=>{const original=window.fetch;window.fetch=async function(input,options={}){const u=new URL(typeof input==='string'?input:input.url,location.href);if(u.origin!=='https://vputipoputka.ru'||!u.pathname.startsWith('/api/'))return original.call(this,input,options);const headers=new Headers(options.headers||{});const r=JSON.parse(window.__PoPutiIsolatedApi.request(u.pathname+u.search,options.method||'GET',options.body||'',headers.get('Authorization')||''));return new Response(r.body,{status:r.status,headers:{'Content-Type':'application/json'}})};loadEmailAuthConfig();return true})()";
}
