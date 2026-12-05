package com.digitaldodo.arth.core.security

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.util.Base64
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import com.digitaldodo.arth.BuildConfig
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import java.security.MessageDigest
import java.security.SecureRandom

sealed class GoogleAuthResult {
    data class Success(val idToken: String, val email: String?, val rawNonce: String) : GoogleAuthResult()
    object Cancelled : GoogleAuthResult()
    data class NoCredential(val message: String, val canFallbackToBrowser: Boolean = true) : GoogleAuthResult()
    data class PlayServicesUnavailable(val message: String, val canFallbackToBrowser: Boolean = true) : GoogleAuthResult()
    data class ConfigurationError(val message: String, val canFallbackToBrowser: Boolean = true) : GoogleAuthResult()
    data class NetworkError(val message: String) : GoogleAuthResult()
    data class Failure(
        val message: String,
        val canFallbackToBrowser: Boolean = false,
        val cause: Throwable? = null
    ) : GoogleAuthResult()
}

class GoogleAuthManager(context: Context) {
    private val credentialManager = CredentialManager.create(context)

    private fun generateNoncePair(): Pair<String, String> {
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        val rawNonce = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        val digest = MessageDigest.getInstance("SHA-256").digest(rawNonce.toByteArray(Charsets.UTF_8))
        val hashedNonce = digest.joinToString("") { "%02x".format(it) }
        return rawNonce to hashedNonce
    }

    suspend fun signIn(activity: Activity): GoogleAuthResult {
        val serverClientId = BuildConfig.GOOGLE_WEB_CLIENT_ID.trim()
        if (serverClientId.isBlank()) {
            return GoogleAuthResult.ConfigurationError(
                message = "Google Sign-In client ID is missing in this build. Continue in your browser or sign in with your email and password."
            )
        }

        if (!isPlayServicesEnabled(activity)) {
            Log.w("GoogleAuthManager", "Google Play Services package is missing or disabled")
            return GoogleAuthResult.PlayServicesUnavailable(
                message = "Google Play Services is unavailable or disabled on this device. Continue Google Sign-In in your browser or sign in with your password."
            )
        }

        // 1. Prefer the explicit Sign-In with Google bottom sheet (avoids One Tap cooldowns).
        val explicitResult = requestSignInWithGoogle(activity, serverClientId)
        if (explicitResult !is GoogleAuthResult.NoCredential) {
            return explicitResult
        }

        // 2. Fall back to GetGoogleIdOption across all device accounts for devices/Play Services
        //    builds where only GoogleIdOption returns the credential.
        val allAccountsResult = requestGoogleId(activity, serverClientId, authorizedOnly = false)
        if (allAccountsResult !is GoogleAuthResult.NoCredential) {
            return allAccountsResult
        }

        return GoogleAuthResult.NoCredential(
            message = "No Google account credential was returned on this device. Ensure a Google account is signed in on Android, or continue in your browser."
        )
    }

    private suspend fun requestSignInWithGoogle(
        activity: Activity,
        serverClientId: String
    ): GoogleAuthResult {
        val (rawNonce, hashedNonce) = generateNoncePair()
        val option = GetSignInWithGoogleOption.Builder(serverClientId)
            .setNonce(hashedNonce)
            .build()
        return requestCredential(
            activity = activity,
            request = GetCredentialRequest.Builder().addCredentialOption(option).build(),
            rawNonce = rawNonce,
            attempt = "sign_in_with_google"
        )
    }

    private suspend fun requestGoogleId(
        activity: Activity,
        serverClientId: String,
        authorizedOnly: Boolean
    ): GoogleAuthResult {
        val (rawNonce, hashedNonce) = generateNoncePair()
        val option = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(authorizedOnly)
            .setServerClientId(serverClientId)
            .setAutoSelectEnabled(false)
            .setNonce(hashedNonce)
            .build()
        return requestCredential(
            activity = activity,
            request = GetCredentialRequest.Builder().addCredentialOption(option).build(),
            rawNonce = rawNonce,
            attempt = if (authorizedOnly) "authorized_accounts" else "all_accounts"
        )
    }

    private suspend fun requestCredential(
        activity: Activity,
        request: GetCredentialRequest,
        rawNonce: String,
        attempt: String
    ): GoogleAuthResult {
        return try {
            val response = credentialManager.getCredential(
                request = request,
                context = activity
            )
            val credential = response.credential
            if (credential is CustomCredential &&
                credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
            ) {
                val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(credential.data)
                val token = googleIdTokenCredential.idToken.trim()
                if (token.isBlank()) {
                    GoogleAuthResult.Failure(
                        message = "Google returned an empty ID token. Please try again or continue in your browser.",
                        canFallbackToBrowser = true
                    )
                } else {
                    GoogleAuthResult.Success(
                        idToken = token,
                        email = googleIdTokenCredential.id,
                        rawNonce = rawNonce
                    )
                }
            } else {
                GoogleAuthResult.Failure(
                    message = "Unexpected credential type returned by Android Credential Manager.",
                    canFallbackToBrowser = true
                )
            }
        } catch (e: GetCredentialCancellationException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.Cancelled
        } catch (e: NoCredentialException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.NoCredential(
                message = "No Google account credential available in Android Credential Manager."
            )
        } catch (e: GetCredentialProviderConfigurationException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.PlayServicesUnavailable(
                message = "Google Credential Provider is unavailable or Play Services needs an update. Continue in your browser or sign in with your password."
            )
        } catch (e: GetCredentialUnsupportedException) {
            logCredentialFailure(attempt, e)
            GoogleAuthResult.PlayServicesUnavailable(
                message = "Native Google Credential Manager is unsupported on this device. Continue Google Sign-In in your browser."
            )
        } catch (e: GetCredentialException) {
            logCredentialFailure(attempt, e)
            classifyGetCredentialException(activity.packageName, e)
        } catch (e: Exception) {
            Log.w("GoogleAuthManager", "Credential Manager attempt=$attempt failed with ${e.javaClass.simpleName}")
            GoogleAuthResult.Failure(
                message = "Native Google sign-in could not be completed. You can retry or continue in your browser.",
                canFallbackToBrowser = true,
                cause = e
            )
        }
    }

    private fun isPlayServicesEnabled(context: Context): Boolean {
        return try {
            val info = context.packageManager.getPackageInfo("com.google.android.gms", 0)
            info.applicationInfo?.enabled == true
        } catch (_: PackageManager.NameNotFoundException) {
            false
        } catch (_: Exception) {
            true
        }
    }

    companion object {
        internal fun classifyGetCredentialException(
            packageName: String,
            exception: GetCredentialException
        ): GoogleAuthResult {
            val lower = (exception.message ?: "").lowercase()
            return when {
                lower.contains("developer_error") ||
                    lower.contains("10:") ||
                    lower.contains("16:") ||
                    lower.contains("28444") ||
                    lower.contains("caller not verified") ||
                    lower.contains("cannot find a matching credential") ||
                    lower.contains("sha-1") ||
                    lower.contains("signature") -> {
                    GoogleAuthResult.ConfigurationError(
                        message = "Google OAuth client configuration does not match $packageName and its signing certificate. Continue in your browser or verify the Android OAuth client in Google Cloud Console."
                    )
                }
                lower.contains("service_invalid") ||
                    lower.contains("service_missing") ||
                    lower.contains("service_disabled") ||
                    lower.contains("17:") ||
                    lower.contains("api_not_connected") -> {
                    GoogleAuthResult.PlayServicesUnavailable(
                        message = "Google Play Services could not complete sign-in. Continue in your browser or sign in with your password."
                    )
                }
                lower.contains("network") ||
                    lower.contains("timeout") ||
                    lower.contains("unable to resolve") ||
                    Regex("(^|\\D)7:").containsMatchIn(lower) -> {
                    GoogleAuthResult.NetworkError(
                        message = "Network error contacting Google Play Services. Check your internet connection and try again."
                    )
                }
                lower.contains("play services") -> {
                    GoogleAuthResult.PlayServicesUnavailable(
                        message = "Google Play Services could not complete sign-in. Continue in your browser or sign in with your password."
                    )
                }
                else -> {
                    GoogleAuthResult.Failure(
                        message = exception.message?.takeIf { it.isNotBlank() }
                            ?: "Google Sign-In failed (${exception.type}).",
                        canFallbackToBrowser = true,
                        cause = exception
                    )
                }
            }
        }
    }

    private fun logCredentialFailure(attempt: String, exception: GetCredentialException) {
        // Keep diagnostics useful without ever logging Google ID or session tokens.
        Log.w(
            "GoogleAuthManager",
            "Credential Manager attempt=$attempt failed with ${exception.javaClass.simpleName} (type=${exception.type})"
        )
    }
}
