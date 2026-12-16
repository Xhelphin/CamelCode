//! Outgoing HTTP(S) for every CamelCode feature (plugins today, more later).
//!
//! All requests should be made with an agent from [`agent_builder`], so that the proxy and TLS
//! settings apply everywhere. Servers are trusted if their certificate chains to a root that is
//! either bundled with CamelCode (Mozilla's list) or installed on the computer (the Windows
//! certificate store, the macOS keychain, or the system bundle on Linux, also `SSL_CERT_FILE`),
//! so proxies whose CA the OS already trusts just work.
//!
//! The `network.insecureTls` setting turns off certificate checks altogether,
//! for proxies that intercept TLS with a certificate the bundled roots don't trust. It is read
//! from the global settings file only: a project's `.camelcode/settings.json` can't turn it on.
use crate::settings::{config_dir, read_json};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, RootCertStore, SignatureScheme};
use once_cell::sync::Lazy;
use std::sync::Arc;
use tauri::AppHandle;

pub const INSECURE_TLS_KEY: &str = "network.insecureTls";

/// Whether TLS certificate verification is disabled in the global settings.
pub fn insecure_tls(app: &AppHandle) -> bool {
    read_json(&config_dir(app).join("settings.json"))
        .get(INSECURE_TLS_KEY)
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

/// A ureq agent builder with CamelCode's network settings applied: the system proxy
/// (HTTPS_PROXY / HTTP_PROXY / ALL_PROXY), the bundled and system root certificates, and,
/// if `insecure`, no certificate verification at all.
pub fn agent_builder(insecure: bool) -> ureq::AgentBuilder {
    static SECURE: Lazy<Arc<rustls::ClientConfig>> = Lazy::new(|| Arc::new(secure_config(&system_roots().0)));
    static INSECURE: Lazy<Arc<rustls::ClientConfig>> = Lazy::new(|| Arc::new(insecure_config()));
    let config = if insecure { INSECURE.clone() } else { SECURE.clone() };
    ureq::AgentBuilder::new().try_proxy_from_env(true).tls_config(config)
}

/// Certificates from the OS store, and the errors from reading it (a store that can't be
/// read is not fatal: the bundled roots still apply).
fn system_roots() -> (Vec<CertificateDer<'static>>, Vec<String>) {
    let r = rustls_native_certs::load_native_certs();
    (r.certs, r.errors.iter().map(|e| e.to_string()).collect())
}

/// The bundled Mozilla roots plus `extra` (certificates that don't parse are skipped).
fn root_store(extra: &[CertificateDer<'static>]) -> RootCertStore {
    let mut roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    roots.add_parsable_certificates(extra.iter().cloned());
    roots
}

#[allow(deprecated)] // see insecure_config
fn secure_config(extra: &[CertificateDer<'static>]) -> rustls::ClientConfig {
    rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .with_root_certificates(root_store(extra))
        .with_no_client_auth()
}

// The same *ring* provider ureq 2 uses for its own TLS config (deprecated only as a nudge
// towards aws-lc-rs for post-quantum key exchange).
#[allow(deprecated)]
fn insecure_config() -> rustls::ClientConfig {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyCert(provider)))
        .with_no_client_auth()
}

/// Accepts any certificate chain and host name. Handshake signatures are still checked, so
/// the connection is encrypted to whoever holds the presented certificate's key.
#[derive(Debug)]
struct AcceptAnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AcceptAnyCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insecure_config_uses_the_permissive_verifier() {
        // Building must not panic (protocol versions / provider mismatch).
        let c = insecure_config();
        assert!(format!("{:?}", c).contains("AcceptAnyCert"));
        let _ = agent_builder(true).build();
        let _ = agent_builder(false).build();
    }

    #[test]
    fn system_certificates_are_added_to_the_bundled_roots() {
        let bundled = root_store(&[]).len();
        assert!(bundled > 100);
        let (system, _errors) = system_roots();
        // Some roots are in both lists, so only "no fewer" is certain.
        assert!(root_store(&system).len() >= bundled);
    }
}
