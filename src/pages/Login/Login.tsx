import { appFieldProps } from "../../lib/native";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../../lib/supabaseClient";
import { FaEye, FaEyeSlash, FaCheckCircle } from "react-icons/fa";
import "./Login.css"
import { takeAccountDeletedNotice } from "../../lib/accountGone";
import { showInfo } from "../../lib/notify";

function Login() {
    const navigate = useNavigate();

    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");

    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState("");

    const [showPassword, setShowPassword] = useState(false);

    // Sent here because the account was deleted on another device.
    useEffect(() => {
        if (takeAccountDeletedNotice()) {
            showInfo("This account was deleted, so this device has been signed out.", "Account deleted");
        }
    }, []);

    async function handleLogin(e:React.FormEvent<HTMLFormElement>) {
        e.preventDefault();
        setLoading(true);
        setMessage("");

        const {error} = await supabase.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            setMessage(error.message);
            setLoading(false);
            return;
        }

        setLoading(true);
        navigate("/dashboard");

    }


    return (
        <>
            <div className="mb">
                <div className="mb-desktop-aside">
                    <div className="mb-desktop-aside-inner">
                        <img src="/logo-white.png" alt="Billio" className="mb-desktop-logo" />
                        <span className="mb-desktop-badge">Built for coaches, tutors &amp; more</span>
                        <p className="mb-desktop-heading">Welcome back.</p>
                        <p>Pick up right where you left off — your students, lessons, and invoices are exactly how you left them.</p>
                        <ul className="mb-desktop-points">
                            <li><span className="mb-desktop-point-icon"><FaCheckCircle /></span> Schedule lessons in seconds</li>
                            <li><span className="mb-desktop-point-icon"><FaCheckCircle /></span> Send branded invoices automatically</li>
                            <li><span className="mb-desktop-point-icon"><FaCheckCircle /></span> Track earnings in one dashboard</li>
                        </ul>
                    </div>
                </div>
                <div className="mb-wrapper">
                    <img className="mb-logo" src="/logo-white.png" alt="Billio" />
                    <div className="mb-form">
                        <img className="mb-form-logo" 
                            alt="Login Illustration" 
                            src="./login_logo.png">
                        </img>
                        <h1 className="mb-form-title">Login</h1>
                        <form onSubmit={handleLogin}>
                            <div className="input-block">
                                <label htmlFor="email">Email</label>
                                <input 
                                    id="email"
                                    type="email"
                                    {...appFieldProps.email}
                                    value={email} 
                                    onChange={(e) => setEmail(e.target.value)}
                                    required
                                />
                            </div>
                            <div className="input-block">
                                <label htmlFor="password">Password</label>

                                <div className="password-wrapper">
                                    <input
                                    id="password"
                                    type={showPassword ? "text" : "password"}
                                    {...appFieldProps.currentPassword}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    required
                                    />

                                    <button
                                    type="button"
                                    className="password-toggle"
                                    onClick={() => setShowPassword(!showPassword)}
                                    >
                                    {showPassword ? <FaEyeSlash /> : <FaEye />}
                                    </button>
                                </div>
                            </div>
                            <Link to="/forgot-password" className="mb-fp-link">
                                Forgot Password?
                            </Link>
                            {message && (
                                <p className="error-message">
                                    {message}
                                </p>
                            )}
                            <button type="submit" disabled={loading}>{loading ? "Logging in..." : "Login"}</button>
                        </form>
                    </div>
                    <div className="mb-signup">Don't have an account? <Link to="/signup">Sign Up</Link></div>
                </div>
            </div>
        </>
        
    );
}

export default Login;