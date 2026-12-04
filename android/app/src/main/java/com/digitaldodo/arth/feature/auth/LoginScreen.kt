package com.digitaldodo.arth.feature.auth

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.digitaldodo.arth.core.designsystem.ArthButton
import com.digitaldodo.arth.core.designsystem.ArthCard
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.core.designsystem.BrandCopper
import com.digitaldodo.arth.core.designsystem.BrandEvergreen
import com.digitaldodo.arth.core.designsystem.DelayedPasswordTextField
import com.digitaldodo.arth.core.designsystem.GoogleSignInButton
import com.digitaldodo.arth.core.designsystem.SpendSenseBrandLockup
import com.digitaldodo.arth.core.designsystem.ThemeMode
import com.digitaldodo.arth.core.designsystem.ThemePreferenceStore
import com.digitaldodo.arth.core.designsystem.arthBottomBarInsets
import com.digitaldodo.arth.core.designsystem.arthTopBarInsets

@Composable
fun LoginScreen(
    viewModel: AuthViewModel,
    onLoginSuccess: () -> Unit
) {
    val state by viewModel.uiState.collectAsState()
    val themeMode by ThemePreferenceStore.themeMode.collectAsState()
    val focusManager = LocalFocusManager.current
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val scrollState = rememberScrollState()
    val isDark = when (themeMode) {
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
    }
    val isBusy = state.isLoading || state.isGoogleLoading

    LaunchedEffect(state.isAuthenticated) {
        if (state.isAuthenticated) {
            onLoginSuccess()
        }
    }

    LaunchedEffect(Unit) {
        viewModel.checkAuthConnectivity()
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedContainerColor = MaterialTheme.colorScheme.background,
        unfocusedContainerColor = MaterialTheme.colorScheme.background,
        disabledContainerColor = ArthTheme.colors.surfaceSubtle,
        focusedBorderColor = if (isDark) ArthTheme.colors.emerald else BrandEvergreen,
        unfocusedBorderColor = ArthTheme.colors.border,
        focusedLabelColor = if (isDark) ArthTheme.colors.emerald else BrandEvergreen,
        unfocusedLabelColor = ArthTheme.colors.textSecondary,
        cursorColor = MaterialTheme.colorScheme.onSurface,
        focusedTextColor = MaterialTheme.colorScheme.onSurface,
        unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
        focusedPlaceholderColor = ArthTheme.colors.textMuted,
        unfocusedPlaceholderColor = ArthTheme.colors.textMuted
    )

    val evergreenAccent = if (isDark) ArthTheme.colors.emerald else BrandEvergreen
    val evergreenSoft = if (isDark) BrandEvergreen.copy(alpha = 0.36f) else Color(0xFFEEF4F2)

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .arthTopBarInsets()
                .arthBottomBarInsets()
                .imePadding()
                .verticalScroll(scrollState)
                .padding(horizontal = 20.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Top Utility Bar: Single clear connectivity indicator + Paper/Obsidian Theme Switcher
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                ConnectionBadge(
                    state = state,
                    onRetry = { viewModel.checkAuthConnectivity() }
                )

                Spacer(Modifier.width(8.dp))

                ThemePillToggle(
                    isDark = isDark,
                    onSelectTheme = { dark ->
                        ThemePreferenceStore.setThemeMode(
                            context,
                            if (dark) ThemeMode.DARK else ThemeMode.LIGHT
                        )
                    }
                )
            }

            Spacer(Modifier.height(22.dp))

            // Brand Identity Header (Ledger Minimal lockup + architectural accent bar)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                SpendSenseBrandLockup(
                    badge = "Ledger",
                    markSize = 30.dp
                )

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Box(
                        modifier = Modifier
                            .width(28.dp)
                            .height(2.dp)
                            .clip(RoundedCornerShape(1.dp))
                            .background(BrandEvergreen)
                    )
                    Box(
                        modifier = Modifier
                            .width(12.dp)
                            .height(2.dp)
                            .clip(RoundedCornerShape(1.dp))
                            .background(BrandCopper)
                    )
                    Text(
                        text = "Personal Financial Ledger",
                        style = MaterialTheme.typography.labelMedium,
                        color = ArthTheme.colors.textSecondary
                    )
                }

                Text(
                    text = "Intentional integer-paise tracking with private account sync.",
                    style = MaterialTheme.typography.bodySmall,
                    color = ArthTheme.colors.textMuted
                )
            }

            Spacer(Modifier.height(18.dp))

            // Primary Archival Authentication Card
            ArthCard(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp),
                backgroundColor = MaterialTheme.colorScheme.surface,
                borderColor = ArthTheme.colors.border,
                shapeRadius = 8.dp
            ) {
                // Restrained Evergreen-Copper hairline bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(2.dp)
                        .clip(RoundedCornerShape(1.dp))
                ) {
                    Box(
                        modifier = Modifier
                            .weight(0.78f)
                            .fillMaxHeight()
                            .background(BrandEvergreen)
                    )
                    Box(
                        modifier = Modifier
                            .weight(0.22f)
                            .fillMaxHeight()
                            .background(BrandCopper)
                    )
                }

                Spacer(Modifier.height(16.dp))

                // Title & subtitle for active auth mode
                Text(
                    text = when (state.authMode) {
                        AuthMode.SIGN_IN -> "Sign in to SpendSense"
                        AuthMode.SIGN_UP -> "Create your ledger account"
                        AuthMode.FORGOT_PASSWORD -> "Reset password"
                    },
                    style = MaterialTheme.typography.titleLarge.copy(
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 20.sp,
                        letterSpacing = (-0.3).sp
                    ),
                    color = MaterialTheme.colorScheme.onSurface
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = when (state.authMode) {
                        AuthMode.SIGN_IN -> "Access your transactions, balances, and synced ledger."
                        AuthMode.SIGN_UP -> "Set up your SpendSense ledger credentials."
                        AuthMode.FORGOT_PASSWORD -> "Enter your email or username for a recovery link."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = ArthTheme.colors.textSecondary
                )

                // Sign In / Create Account Mode Switcher
                if (state.authMode != AuthMode.FORGOT_PASSWORD) {
                    Spacer(Modifier.height(16.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(6.dp))
                            .background(ArthTheme.colors.surfaceSubtle)
                            .border(1.dp, ArthTheme.colors.border, RoundedCornerShape(6.dp))
                            .padding(3.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        ModeTab(
                            label = "Sign In",
                            selected = state.authMode == AuthMode.SIGN_IN,
                            enabled = !isBusy,
                            modifier = Modifier.weight(1f),
                            onClick = { viewModel.setAuthMode(AuthMode.SIGN_IN) }
                        )
                        ModeTab(
                            label = "Create Account",
                            selected = state.authMode == AuthMode.SIGN_UP,
                            enabled = !isBusy,
                            modifier = Modifier.weight(1f),
                            onClick = { viewModel.setAuthMode(AuthMode.SIGN_UP) }
                        )
                    }
                }

                // Prioritized single status feedback slot (avoids competing warning cards)
                when {
                    state.errorMessage != null -> {
                        Spacer(Modifier.height(14.dp))
                        AuthErrorAlert(
                            message = state.errorMessage!!,
                            showBrowserGoogleFallback = state.canOfferBrowserGoogleFallback,
                            onContinueInBrowser = { viewModel.launchBrowserGoogleSignIn(context) },
                            onDismiss = { viewModel.clearStatusMessages() }
                        )
                    }
                    state.successMessage != null -> {
                        Spacer(Modifier.height(14.dp))
                        AuthSuccessAlert(
                            message = state.successMessage!!,
                            onDismiss = { viewModel.clearStatusMessages() }
                        )
                    }
                    !state.isDeviceOnline || (!state.isAuthServiceReady && state.connectionState == ConnectionState.UNAVAILABLE) -> {
                        Spacer(Modifier.height(14.dp))
                        DiagnosticConnectionBanner(
                            isDeviceOnline = state.isDeviceOnline,
                            notice = state.connectionNotice,
                            onRetry = { viewModel.checkAuthConnectivity() }
                        )
                    }
                }

                Spacer(Modifier.height(16.dp))

                when (state.authMode) {
                    AuthMode.SIGN_IN -> {
                        OutlinedTextField(
                            value = state.identifier,
                            onValueChange = { viewModel.onIdentifierChanged(it) },
                            label = { Text("Username or Email") },
                            placeholder = { Text("rahul_sharma or you@domain.com") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !isBusy,
                            shape = RoundedCornerShape(6.dp),
                            colors = fieldColors,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Email,
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Next
                            ),
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Down) }
                            )
                        )

                        Spacer(Modifier.height(12.dp))

                        DelayedPasswordTextField(
                            value = state.password,
                            onValueChange = { viewModel.onPasswordChanged(it) },
                            label = "Password",
                            isPasswordVisible = state.isPasswordVisible,
                            onTogglePasswordVisibility = { viewModel.togglePasswordVisibility() },
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !isBusy,
                            imeAction = ImeAction.Done,
                            keyboardActions = KeyboardActions(
                                onDone = {
                                    focusManager.clearFocus()
                                    viewModel.login(onLoginSuccess)
                                }
                            )
                        )

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp),
                            horizontalArrangement = Arrangement.End
                        ) {
                            Text(
                                text = "Forgot password?",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (isBusy) ArthTheme.colors.textMuted else ArthTheme.colors.textSecondary,
                                modifier = Modifier
                                    .clickable(enabled = !isBusy) {
                                        viewModel.setAuthMode(AuthMode.FORGOT_PASSWORD)
                                    }
                                    .padding(vertical = 8.dp, horizontal = 4.dp)
                            )
                        }

                        Spacer(Modifier.height(14.dp))

                        ArthButton(
                            text = "Sign In",
                            onClick = {
                                focusManager.clearFocus()
                                viewModel.login(onLoginSuccess)
                            },
                            isLoading = state.isLoading,
                            enabled = !isBusy,
                            modifier = Modifier.fillMaxWidth(),
                            backgroundColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary
                        )

                        Spacer(Modifier.height(14.dp))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            HorizontalDivider(
                                modifier = Modifier.weight(1f),
                                color = ArthTheme.colors.border
                            )
                            Text(
                                text = "  or  ",
                                style = MaterialTheme.typography.labelSmall,
                                color = ArthTheme.colors.textMuted
                            )
                            HorizontalDivider(
                                modifier = Modifier.weight(1f),
                                color = ArthTheme.colors.border
                            )
                        }

                        Spacer(Modifier.height(14.dp))

                        GoogleSignInButton(
                            text = if (state.isGoogleLoading) "Connecting Google..." else "Continue with Google",
                            onClick = {
                                focusManager.clearFocus()
                                if (activity != null) {
                                    viewModel.signInWithNativeGoogle(activity, onLoginSuccess)
                                } else {
                                    viewModel.onAuthError("Native Google sign-in requires an active screen context.")
                                }
                            },
                            enabled = !isBusy,
                            isLoading = state.isGoogleLoading,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }

                    AuthMode.SIGN_UP -> {
                        OutlinedTextField(
                            value = state.email,
                            onValueChange = { viewModel.onEmailChanged(it) },
                            label = { Text("Email Address") },
                            placeholder = { Text("you@domain.com") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !isBusy,
                            shape = RoundedCornerShape(6.dp),
                            colors = fieldColors,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Email,
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Next
                            ),
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Down) }
                            )
                        )

                        Spacer(Modifier.height(12.dp))

                        OutlinedTextField(
                            value = state.username,
                            onValueChange = { viewModel.onUsernameChanged(it) },
                            label = { Text("Username (Optional)") },
                            placeholder = { Text("e.g. rahul_sharma") },
                            supportingText = {
                                Text("3-20 lowercase characters: letters, numbers, underscores")
                            },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !isBusy,
                            shape = RoundedCornerShape(6.dp),
                            colors = fieldColors,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Text,
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Next
                            ),
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Down) }
                            )
                        )

                        Spacer(Modifier.height(12.dp))

                        DelayedPasswordTextField(
                            value = state.password,
                            onValueChange = { viewModel.onPasswordChanged(it) },
                            label = "Password",
                            supportingText = { Text("Minimum 8 characters") },
                            isPasswordVisible = state.isPasswordVisible,
                            onTogglePasswordVisibility = { viewModel.togglePasswordVisibility() },
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !isBusy,
                            imeAction = ImeAction.Next,
                            keyboardActions = KeyboardActions(
                                onNext = { focusManager.moveFocus(FocusDirection.Down) }
                            )
                        )

                        Spacer(Modifier.height(12.dp))

                        DelayedPasswordTextField(
                            value = state.confirmPassword,
                            onValueChange = { viewModel.onConfirmPasswordChanged(it) },
                            label = "Confirm Password",
                            isPasswordVisible = state.isConfirmPasswordVisible,
                            onTogglePasswordVisibility = { viewModel.toggleConfirmPasswordVisibility() },
                            toggleContentDescription = if (state.isConfirmPasswordVisible) "Hide confirm password" else "Show confirm password",
                            colors = fieldColors,
                            modifier = Modifier.fillMaxWidth(),
                            enabled = !isBusy,
                            imeAction = ImeAction.Done,
                            keyboardActions = KeyboardActions(
                                onDone = {
                                    focusManager.clearFocus()
                                    viewModel.signUp(onLoginSuccess)
                                }
                            )
                        )

                        Spacer(Modifier.height(18.dp))

                        ArthButton(
                            text = "Create Account",
                            onClick = {
                                focusManager.clearFocus()
                                viewModel.signUp(onLoginSuccess)
                            },
                            isLoading = state.isLoading,
                            enabled = !isBusy,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }

                    AuthMode.FORGOT_PASSWORD -> {
                        OutlinedTextField(
                            value = state.identifier,
                            onValueChange = { viewModel.onIdentifierChanged(it) },
                            label = { Text("Username or Email") },
                            placeholder = { Text("you@domain.com or username") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !isBusy,
                            shape = RoundedCornerShape(6.dp),
                            colors = fieldColors,
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Email,
                                autoCorrectEnabled = false,
                                imeAction = ImeAction.Done
                            ),
                            keyboardActions = KeyboardActions(
                                onDone = {
                                    focusManager.clearFocus()
                                    viewModel.forgotPassword()
                                }
                            )
                        )

                        Spacer(Modifier.height(18.dp))

                        ArthButton(
                            text = "Send Reset Link",
                            onClick = {
                                focusManager.clearFocus()
                                viewModel.forgotPassword()
                            },
                            isLoading = state.isLoading,
                            enabled = !isBusy,
                            modifier = Modifier.fillMaxWidth()
                        )

                        Spacer(Modifier.height(14.dp))

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center
                        ) {
                            Text(
                                text = "Back to Sign In",
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                                color = if (isBusy) ArthTheme.colors.textMuted else MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .clickable(enabled = !isBusy) {
                                        viewModel.setAuthMode(AuthMode.SIGN_IN)
                                    }
                                    .padding(6.dp)
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(18.dp))

            // Quiet Offline Option & Archival Integrity Footnote
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = "Integer paise · Zero telemetry",
                    style = MaterialTheme.typography.labelSmall,
                    color = ArthTheme.colors.textMuted
                )
                Text(
                    text = "Continue Offline",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                    color = if (isBusy) ArthTheme.colors.textMuted else ArthTheme.colors.textSecondary,
                    modifier = Modifier
                        .clickable(enabled = !isBusy) { viewModel.continueOffline(onLoginSuccess) }
                        .padding(vertical = 6.dp, horizontal = 4.dp)
                )
            }
        }
    }
}

private fun Context.findActivity(): Activity? {
    var current: Context? = this
    while (current != null) {
        if (current is Activity) return current
        current = (current as? ContextWrapper)?.baseContext
    }
    return null
}

@Composable
private fun ModeTab(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit
) {
    Surface(
        modifier = modifier
            .clip(RoundedCornerShape(4.dp))
            .clickable(enabled = enabled, onClick = onClick),
        shape = RoundedCornerShape(4.dp),
        color = if (selected) MaterialTheme.colorScheme.surface else Color.Transparent,
        border = if (selected) BorderStroke(1.dp, ArthTheme.colors.border) else null
    ) {
        Box(
            modifier = Modifier.padding(vertical = 8.dp, horizontal = 8.dp),
            contentAlignment = Alignment.Center
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = if (selected) MaterialTheme.colorScheme.onSurface else ArthTheme.colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun ThemePillToggle(
    isDark: Boolean,
    onSelectTheme: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .background(ArthTheme.colors.surfaceSubtle)
            .border(1.dp, ArthTheme.colors.border, RoundedCornerShape(4.dp))
            .padding(2.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        ThemePillOption(
            label = "Paper",
            dotColor = BrandCopper,
            selected = !isDark,
            onClick = { onSelectTheme(false) }
        )
        ThemePillOption(
            label = "Obsidian",
            dotColor = BrandEvergreen,
            selected = isDark,
            onClick = { onSelectTheme(true) }
        )
    }
}

@Composable
private fun ThemePillOption(
    label: String,
    dotColor: Color,
    selected: Boolean,
    onClick: () -> Unit
) {
    Surface(
        modifier = Modifier
            .clip(RoundedCornerShape(3.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(3.dp),
        color = if (selected) MaterialTheme.colorScheme.surface else Color.Transparent,
        border = if (selected) BorderStroke(1.dp, ArthTheme.colors.border) else null
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(dotColor)
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = if (selected) MaterialTheme.colorScheme.onSurface else ArthTheme.colors.textSecondary
            )
        }
    }
}

@Composable
private fun ConnectionBadge(
    state: AuthUiState,
    onRetry: () -> Unit
) {
    val (dotColor, label) = when {
        !state.isDeviceOnline -> ArthTheme.colors.textMuted to "Offline · Local mode"
        state.connectionState == ConnectionState.CHECKING -> ArthTheme.colors.textMuted to "Checking status..."
        !state.isAuthServiceReady || state.connectionState == ConnectionState.UNAVAILABLE ->
            ArthTheme.colors.crimson to "Sign-in unavailable"
        !state.isLedgerSyncReady -> ArthTheme.colors.emerald to "Sign-in ready · Sync waking"
        else -> ArthTheme.colors.emerald to "Sign-in & sync ready"
    }

    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .background(ArthTheme.colors.surfaceSubtle)
            .border(1.dp, ArthTheme.colors.border, RoundedCornerShape(4.dp))
            .clickable { onRetry() }
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = ArthTheme.colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun DiagnosticConnectionBanner(
    isDeviceOnline: Boolean,
    notice: String?,
    onRetry: () -> Unit
) {
    val containerColor = if (!isDeviceOnline) ArthTheme.colors.surfaceSubtle else ArthTheme.colors.amberContainer
    val borderColor = if (!isDeviceOnline) ArthTheme.colors.border else BrandCopper.copy(alpha = 0.45f)
    val textColor = if (!isDeviceOnline) ArthTheme.colors.textSecondary else ArthTheme.colors.amber

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(6.dp))
            .background(containerColor)
            .border(1.dp, borderColor, RoundedCornerShape(6.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text(
            text = notice ?: if (!isDeviceOnline) {
                "No internet connection. Reconnect to sign in, or Continue Offline."
            } else {
                "Sign-in service is temporarily unavailable."
            },
            style = MaterialTheme.typography.bodySmall,
            color = textColor,
            modifier = Modifier.weight(1f)
        )
        IconButton(
            onClick = onRetry,
            modifier = Modifier.size(32.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Refresh,
                contentDescription = "Retry connection check",
                tint = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.size(16.dp)
            )
        }
    }
}

@Composable
private fun AuthErrorAlert(
    message: String,
    showBrowserGoogleFallback: Boolean,
    onContinueInBrowser: () -> Unit,
    onDismiss: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(6.dp))
            .background(ArthTheme.colors.crimsonContainer)
            .border(1.dp, ArthTheme.colors.expenseBorder, RoundedCornerShape(6.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Warning,
                contentDescription = "Error",
                tint = ArthTheme.colors.crimson,
                modifier = Modifier
                    .size(16.dp)
                    .padding(top = 2.dp)
            )
            Text(
                text = message,
                color = ArthTheme.colors.crimson,
                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                modifier = Modifier.weight(1f)
            )
            Text(
                text = "Dismiss",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = ArthTheme.colors.textSecondary,
                modifier = Modifier
                    .clickable { onDismiss() }
                    .padding(horizontal = 4.dp, vertical = 2.dp)
            )
        }

        if (showBrowserGoogleFallback) {
            Text(
                text = "Continue Google Sign-In in browser →",
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier
                    .clickable { onContinueInBrowser() }
                    .padding(start = 24.dp, top = 2.dp, bottom = 2.dp)
            )
        }
    }
}

@Composable
private fun AuthSuccessAlert(
    message: String,
    onDismiss: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(6.dp))
            .background(ArthTheme.colors.emeraldContainer)
            .border(1.dp, ArthTheme.colors.incomeBorder, RoundedCornerShape(6.dp))
            .padding(12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            imageVector = Icons.Default.CheckCircle,
            contentDescription = "Success",
            tint = ArthTheme.colors.emerald,
            modifier = Modifier
                .size(16.dp)
                .padding(top = 2.dp)
        )
        Text(
            text = message,
            color = ArthTheme.colors.emerald,
            style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
            modifier = Modifier.weight(1f)
        )
        Text(
            text = "Dismiss",
            style = MaterialTheme.typography.labelSmall,
            color = ArthTheme.colors.textSecondary,
            modifier = Modifier
                .clickable { onDismiss() }
                .padding(horizontal = 4.dp, vertical = 2.dp)
        )
    }
}
